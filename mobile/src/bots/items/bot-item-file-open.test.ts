import { expect, it, vi } from 'vitest'
import type { Bot } from '../../../../src/shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE } from '../../../../src/shared/terminal/runtime-terminal-file-path'
import type { MobileFilePreviewRpcSender } from '../../files/preview/mobile-file-preview-operations'
import {
  normalizeMobileFilePreviewRouteParams,
  type MobileFilePreviewHref
} from '../../files/preview/mobile-file-preview-route'
import { splitFilePathLineSuffix } from '../../components/markdown/links/markdown-file-path-detection'
import { resolveMobileMarkdownHostFileLink } from '../../files/markdown/mobile-markdown-host-file-link'
import { openBotItemFile, type OpenBotItemFileOptions } from './bot-item-file-open'

function open(
  path: string,
  executionHost?: MobileFilePreviewHref['params']['executionHost'],
  client: MobileFilePreviewRpcSender | null = null,
  options?: OpenBotItemFileOptions & { shareViewer?: Bot['shareViewer'] }
): { pushed: MobileFilePreviewHref[]; toasts: string[] } {
  const pushed: MobileFilePreviewHref[] = []
  const toasts: string[] = []
  openBotItemFile({
    path,
    router: { push: (href) => pushed.push(href) },
    client,
    hostId: 'host-1',
    executionHost,
    worktreeId: 'bot-home',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener only calls t(key, fallback, vars).
    t: ((_key: string, fallback: string) => fallback) as never,
    toast: (message) => toasts.push(message),
    onRequestClose: () => {},
    current: () => true,
    ...options
  })
  return { pushed, toasts }
}

it('opens notes.md at its line and forwards executionHost only for relayed servers', () => {
  const relayed = open('notes.md:12', 'runtime:studio')
  expect(relayed.toasts).toEqual([])
  expect(relayed.pushed.map((href) => href.params)).toEqual([
    expect.objectContaining({
      hostId: 'host-1',
      executionHost: 'runtime:studio',
      relativePath: 'notes.md',
      name: 'notes.md',
      line: '12'
    })
  ])

  const local = open('notes.md:12', LOCAL_EXECUTION_HOST_ID)
  expect(local.pushed[0]?.params.executionHost).toBeUndefined()
})

it('opens Windows-separated links in the folder and refuses relative paths that climb out', () => {
  const dotted = open('.\\notes.md')
  expect(dotted.toasts).toEqual([])
  expect(dotted.pushed[0]?.params).toMatchObject({ relativePath: 'notes.md', name: 'notes.md' })

  const nested = open('docs\\plan.md')
  expect(nested.pushed[0]?.params).toMatchObject({ relativePath: 'docs\\plan.md', name: 'plan.md' })

  for (const outside of ['../other/notes.md', 'docs\\..\\..\\notes.md', '~/notes.md']) {
    const refused = open(outside)
    expect(refused.pushed).toEqual([])
    expect(refused.toasts).toEqual(["{{path}} isn't in this bot's folder"])
  }

  // A POSIX name with a colon is not a drive path.
  expect(open('a:b.md').pushed[0]?.params).toMatchObject({ relativePath: 'a:b.md' })
})

it('opens an absolute path only where the host places it inside a bot folder, without a read grant', async () => {
  const where: Record<string, { worktree: string; relativePath: string | null }> = {
    '/bots/home/notes.md': { worktree: 'bot-home', relativePath: 'notes.md' },
    'C:\\bots\\home\\notes.md': { worktree: 'bot-home', relativePath: 'notes.md' },
    '/repos/app/report.md': { worktree: 'folder:app', relativePath: 'report.md' },
    '/etc/hosts': { worktree: 'bot-home', relativePath: null }
  }
  const client: MobileFilePreviewRpcSender = {
    sendRequest: async (_method, params) => {
      expect(params).toMatchObject({ existenceOnly: true })
      const pathText =
        params && typeof params === 'object' && 'pathText' in params ? String(params.pathText) : ''
      return {
        id: 'r',
        ok: true,
        result: { ...where[pathText], absolutePath: pathText, exists: true, isDirectory: false }
      }
    }
  }
  for (const inside of ['/bots/home/notes.md:3', 'C:\\bots\\home\\notes.md']) {
    const opened = open(inside, undefined, client)
    await vi.waitFor(() => expect(opened.pushed).toHaveLength(1))
    expect(opened.pushed[0]?.params).toMatchObject({
      worktreeId: 'bot-home',
      relativePath: 'notes.md'
    })
  }
  for (const [outside, message] of [
    [
      '/repos/app/report.md',
      "{{path}} isn't in this bot's folder. Open it from its workspace's Files."
    ],
    ['/etc/hosts', "{{path}} isn't in this bot's folder"]
  ]) {
    const refused = open(outside, undefined, client)
    await vi.waitFor(() => expect(refused.toasts).toEqual([message]))
    expect(refused.pushed).toEqual([])
  }
})

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)) : {}
}

it('opens host paths for owner comments while keeping shared-bot teammates and Links chips confined', async () => {
  const seenParams: Record<string, unknown>[] = []
  const client: MobileFilePreviewRpcSender = {
    sendRequest: async (method, params) => {
      expect(method).toBe('files.resolveTerminalPath')
      const record = toRecord(params)
      seenParams.push(record)
      const pathText = String(record.pathText ?? '')
      if (record.existenceOnly === true) {
        return {
          id: 'r-confined',
          ok: true,
          result: {
            worktree: 'bot-home',
            relativePath: null,
            absolutePath: pathText,
            exists: true,
            isDirectory: false
          }
        }
      }
      if (pathText === '/tmp/preview/mock.html' || pathText === '/tmp/name:123') {
        return {
          id: 'r1',
          ok: true,
          result: {
            worktree: 'bot-home',
            relativePath: null,
            absolutePath: pathText,
            exists: true,
            isDirectory: false,
            openTarget: {
              kind: 'absolute-file',
              provider: 'local',
              absolutePath: pathText,
              grantId: 'grant-mock-1',
              readOnly: true
            }
          }
        }
      }
      if (pathText === '/repos/app/report.md') {
        return {
          id: 'r2',
          ok: true,
          result: {
            worktree: 'folder:app',
            relativePath: 'report.md',
            absolutePath: pathText,
            exists: true,
            isDirectory: false,
            openTarget: {
              kind: 'worktree-file',
              provider: 'local',
              relativePath: 'report.md',
              absolutePath: pathText
            }
          }
        }
      }
      if (pathText === '/ssh/outside/mock.html') {
        return {
          id: 'r3',
          ok: false,
          error: { code: 'runtime_error', message: SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE }
        }
      }
      return {
        id: 'r4',
        ok: false,
        error: {
          code: 'rpc_error',
          message: 'rpc_error: files.resolveTerminalPath\n at foo (bar:1)'
        }
      }
    }
  }

  // Differential invariant on the same out-of-folder path: owner opens via grant, teammate & chip stay confined.
  const owner = open('/tmp/preview/mock.html:12:4', 'runtime:studio', client, {
    allowHostFiles: true
  })
  await vi.waitFor(() => expect(owner.pushed).toHaveLength(1))
  expect(owner.toasts).toEqual([])
  expect(seenParams[0]).toEqual({
    worktree: 'id:bot-home',
    pathText: '/tmp/preview/mock.html',
    crossWorkspace: true
  })
  expect(seenParams[0]).not.toHaveProperty('existenceOnly')
  expect(owner.pushed[0]?.params).toEqual({
    hostId: 'host-1',
    executionHost: 'runtime:studio',
    worktreeId: 'bot-home',
    source: 'terminalArtifact',
    absolutePath: '/tmp/preview/mock.html',
    grantId: 'grant-mock-1',
    pathText: '/tmp/preview/mock.html',
    readOnly: '1',
    name: 'mock.html',
    line: '12',
    column: '4'
  })

  const shareViewer: Bot['shareViewer'] = {
    accountId: 'acct-teammate',
    ownerName: 'owner@example.com',
    teammates: []
  }
  const teammate = open('/tmp/preview/mock.html:12:4', undefined, client, {
    allowHostFiles: true,
    shareViewer
  })
  await vi.waitFor(() => expect(teammate.toasts).toEqual(["{{path}} isn't in this bot's folder"]))
  expect(teammate.pushed).toEqual([])

  const linksChip = open('/tmp/preview/mock.html:12:4', undefined, client)
  await vi.waitFor(() => expect(linksChip.toasts).toEqual(["{{path}} isn't in this bot's folder"]))
  expect(linksChip.pushed).toEqual([])
  expect(seenParams[1]).toMatchObject({ existenceOnly: true })
  expect(seenParams[2]).toMatchObject({ existenceOnly: true })

  // Encoded colon in file:// URI preserves the literal filename instead of splitting :123 as a line.
  const encodedColon = open('file:///tmp/name%3A123', undefined, client, { allowHostFiles: true })
  await vi.waitFor(() => expect(encodedColon.pushed).toHaveLength(1))
  expect(seenParams[3]).toEqual({
    worktree: 'id:bot-home',
    pathText: '/tmp/name:123',
    crossWorkspace: true
  })
  expect(encodedColon.pushed[0]?.params).toMatchObject({
    source: 'terminalArtifact',
    absolutePath: '/tmp/name:123',
    grantId: 'grant-mock-1',
    name: 'name:123'
  })
  expect(encodedColon.pushed[0]?.params.line).toBeUndefined()

  const siblingWorkspace = open('/repos/app/report.md', undefined, client, { allowHostFiles: true })
  await vi.waitFor(() => expect(siblingWorkspace.pushed).toHaveLength(1))
  expect(siblingWorkspace.pushed[0]?.params).toMatchObject({
    hostId: 'host-1',
    worktreeId: 'folder:app',
    relativePath: 'report.md',
    name: 'report.md'
  })

  const sshRefused = open('/ssh/outside/mock.html', undefined, client, { allowHostFiles: true })
  await vi.waitFor(() =>
    expect(sshRefused.toasts).toEqual([SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE])
  )
  expect(sshRefused.pushed).toEqual([])

  const rawRefused = open('/tmp/raw/error.html', undefined, client, { allowHostFiles: true })
  await vi.waitFor(() => expect(rawRefused.toasts).toEqual(["Couldn't open /tmp/raw/error.html"]))
  expect(rawRefused.pushed).toEqual([])
})

it('limits the attachment-store route to attachment cards and preserves shared preview confinement', async () => {
  const storePath = '/store/agent-session-attachments/12345678-1234-1234-1234-123456789012/doc.md'
  const seenParams: Record<string, unknown>[] = []
  const client: MobileFilePreviewRpcSender = {
    sendRequest: async (_method, params) => {
      seenParams.push(toRecord(params))
      return {
        id: 'r',
        ok: true,
        result: {
          worktree: 'bot-home',
          relativePath: null,
          absolutePath: storePath,
          exists: true,
          isDirectory: false
        }
      }
    }
  }
  const shareViewer: Bot['shareViewer'] = {
    accountId: 'acct-teammate',
    ownerName: 'owner@example.com',
    teammates: []
  }

  // Real attachment cards open via chatAttachment with zero resolver calls, carrying confined for shareViewer.
  const ownerAttachment = open(storePath, undefined, client, { attachment: true })
  expect(ownerAttachment.pushed[0]?.params).toMatchObject({
    source: 'chatAttachment',
    absolutePath: storePath
  })
  expect(ownerAttachment.pushed[0]?.params.confined).toBeUndefined()

  const sharedAttachment = open(storePath, undefined, client, { attachment: true, shareViewer })
  expect(sharedAttachment.pushed[0]?.params).toMatchObject({
    source: 'chatAttachment',
    absolutePath: storePath,
    confined: '1'
  })
  expect(seenParams).toHaveLength(0)

  // Shared preview route normalization retains confined: '1', blocking nested host-file resolution with zero RPCs.
  const normalized = normalizeMobileFilePreviewRouteParams(
    sharedAttachment.pushed[0]!.params,
    (_key, fallback) => fallback
  )
  expect(normalized.ok).toBe(true)
  if (!normalized.ok) {
    throw new Error('Expected valid chatAttachment route')
  }
  expect(normalized.params.confined).toBe('1')
  const nested = await resolveMobileMarkdownHostFileLink(
    client,
    normalized.params,
    splitFilePathLineSuffix('file:///tmp/out.html')
  )
  expect(nested.ok).toBe(false)
  expect(seenParams).toHaveLength(0)

  // Links chips and shared markdown links matching the attachment-store pattern cannot bypass confinement.
  const chip = open(storePath, undefined, client)
  await vi.waitFor(() => expect(chip.toasts).toEqual(["{{path}} isn't in this bot's folder"]))
  expect(chip.pushed).toEqual([])

  const sharedMarkdown = open(storePath, undefined, client, {
    allowHostFiles: true,
    shareViewer
  })
  await vi.waitFor(() =>
    expect(sharedMarkdown.toasts).toEqual(["{{path}} isn't in this bot's folder"])
  )
  expect(sharedMarkdown.pushed).toEqual([])
  expect(seenParams).toHaveLength(2)
  for (const params of seenParams) {
    expect(params).toMatchObject({ existenceOnly: true })
  }
})

it('rejects unknown openTarget, empty grants, and malformed readOnly, allowing legacy fallback only when openTarget is absent', async () => {
  for (const badResult of [
    {
      worktree: 'bot-home',
      relativePath: 'fallback.md',
      absolutePath: '/tmp/preview/mock.html',
      exists: true,
      isDirectory: false,
      openTarget: { kind: 'unknown' }
    },
    {
      worktree: 'bot-home',
      relativePath: null,
      absolutePath: '/tmp/preview/mock.html',
      exists: true,
      isDirectory: false,
      openTarget: {
        kind: 'absolute-file',
        absolutePath: '/tmp/preview/mock.html',
        grantId: ''
      }
    },
    {
      worktree: 'bot-home',
      relativePath: null,
      absolutePath: '/tmp/preview/mock.html',
      exists: true,
      isDirectory: false,
      openTarget: {
        kind: 'absolute-file',
        absolutePath: '/tmp/preview/mock.html',
        grantId: 'grant-1',
        readOnly: 'true'
      }
    }
  ]) {
    const client: MobileFilePreviewRpcSender = {
      sendRequest: async () => ({ id: 'r-bad', ok: true, result: badResult })
    }
    const rejected = open('/tmp/preview/mock.html', undefined, client, { allowHostFiles: true })
    await vi.waitFor(() =>
      expect(rejected.toasts).toEqual(["Couldn't open /tmp/preview/mock.html"])
    )
    expect(rejected.pushed).toEqual([])
  }

  const legacyClient: MobileFilePreviewRpcSender = {
    sendRequest: async () => ({
      id: 'r-legacy',
      ok: true,
      result: {
        worktree: 'bot-home',
        relativePath: 'legacy.md',
        absolutePath: '/bots/home/legacy.md',
        exists: true,
        isDirectory: false
      }
    })
  }
  const legacy = open('/bots/home/legacy.md', undefined, legacyClient, { allowHostFiles: true })
  await vi.waitFor(() => expect(legacy.pushed).toHaveLength(1))
  expect(legacy.pushed[0]?.params).toMatchObject({
    worktreeId: 'bot-home',
    source: 'worktree',
    relativePath: 'legacy.md',
    name: 'legacy.md'
  })
})
