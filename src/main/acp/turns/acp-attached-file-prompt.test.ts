import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { CUSTOM_ACP_LAUNCH_SPEC } from '../../custom-acp/custom-acp-launch-spec'
import { acpDispatchPrompt } from './acp-prompt-content'
import { readAttachmentProblem } from '../../../shared/agent-session/failures/agent-session-failure-details'

let dir: string
let workspace: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'acp-attached-'))
  workspace = mkdtempSync(join(tmpdir(), 'acp-workspace-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  rmSync(workspace, { recursive: true, force: true })
})

function message(paths: string[], files: string[] | null = paths): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: `read ${paths.map((path) => `@${path}`).join(' ')}` }],
    ...(files ? { files } : {})
  }
}

function prompt(
  body: AgentJournalMessageItem,
  { agent = CUSTOM_ACP_LAUNCH_SPEC.agent, embeddedContext = true } = {}
) {
  return acpDispatchPrompt(body, {
    spec: { ...CUSTOM_ACP_LAUNCH_SPEC, agent },
    connection: {
      initialize: async () => ({
        protocolVersion: 1,
        agentCapabilities: { promptCapabilities: { embeddedContext } }
      })
    },
    cwd: workspace
  })
}

it('embeds an attached text file from outside the workspace, keeping the text reference', async () => {
  const path = join(dir, 'notes.md')
  writeFileSync(path, '﻿# Notes\r\nline two\n')
  expect(await prompt(message([path]))).toEqual([
    { type: 'text', text: `read @${path}` },
    {
      type: 'resource',
      resource: { uri: pathToFileURL(path).href, text: '﻿# Notes\r\nline two\n' }
    }
  ])
})

it('embeds a binary file as a base64 blob', async () => {
  const path = join(dir, 'data.bin')
  const bytes = Buffer.from([0x00, 0xff, 0x10, 0x80, 0x41])
  writeFileSync(path, bytes)
  const blocks = await prompt(message([path]))
  expect(blocks).toContainEqual({
    type: 'resource',
    resource: { uri: pathToFileURL(path).href, blob: bytes.toString('base64') }
  })
})

it('refuses the message when an attached file is over the per-attachment limit', async () => {
  const path = join(dir, 'big.txt')
  writeFileSync(path, Buffer.alloc(20 * 1024 * 1024 + 1, 0x61))
  const refused = await prompt(message([path]))
  const attachment = { reason: 'tooLarge', limit: 20 * 1024 * 1024, subject: 'file' }
  expect(refused).toMatchObject({
    reason: 'A file on this message is larger than 20 MB, so the message was not sent.',
    rejection: { kind: 'attachmentInvalid', attachment }
  })
  // The renderer reads the problem back off the wire; a lost subject would say "An image".
  expect(readAttachmentProblem(attachment)).toEqual(attachment)
})

it('refuses the message when an attached file cannot be read', async () => {
  const refused = await prompt(message([join(dir, 'gone.md')]))
  expect(refused).toMatchObject({ rejection: { kind: 'attachmentUnreadable' } })
})

it('embeds nothing a message does not list as attached', async () => {
  const path = join(dir, 'secret.txt')
  writeFileSync(path, 'secret')
  // Typed text, another agent's message, or a send to an older host carries no `files`.
  expect(await prompt(message([path], null))).toEqual([{ type: 'text', text: `read @${path}` }])
})

it('embeds no listed file that the text does not reference', async () => {
  const shown = join(dir, 'shown.md')
  const hidden = join(dir, 'hidden.md')
  writeFileSync(shown, 'shown')
  writeFileSync(hidden, 'hidden')
  const blocks = await prompt(message([shown], [shown, hidden]))
  expect(blocks).toHaveLength(2)
  expect(blocks).toContainEqual({
    type: 'resource',
    resource: { uri: pathToFileURL(shown).href, text: 'shown' }
  })
})

it('leaves agents that read the disk themselves unchanged', async () => {
  const path = join(dir, 'notes.md')
  writeFileSync(path, 'notes')
  expect(await prompt(message([path]), { agent: 'gemini' })).toEqual([
    { type: 'text', text: `read @${path}` }
  ])
})

it('leaves a chat-only agent without embedded context unchanged', async () => {
  const path = join(dir, 'notes.md')
  writeFileSync(path, 'notes')
  expect(await prompt(message([path]), { embeddedContext: false })).toEqual([
    { type: 'text', text: `read @${path}` }
  ])
})
