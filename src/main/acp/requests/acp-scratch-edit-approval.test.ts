import { link, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COPILOT_LAUNCH_SPEC } from '../../copilot/copilot-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { acpLaunchPermission } from '../launch/acp-launch-permission-modes'
import { nextAcpPermissionPickVersion } from '../options/acp-live-permission-mode'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import type {
  RequestPermissionRequest,
  SessionConfigOption
} from '../generated/acp-protocol.generated'
import type { AcpStructuredPrompts } from './acp-structured-prompts'
import { isAcpEditInsideScratchFolder } from './acp-scratch-edit-approval'
import { acpStructuredPermissionHandler } from './acp-structured-permission-handler'

let root: string
let scratchRoot: string
let ownScratch: string
let siblingScratch: string
let workspace: string
let outsideDir: string

const ALLOW = { outcome: { outcome: 'selected', optionId: 'allow_once' } } as const
const PROMPTED = { outcome: { outcome: 'selected', optionId: 'deny' } } as const
const CANCELLED = { outcome: { outcome: 'cancelled' } } as const
const context = { id: 1, signal: new AbortController().signal }

function editRequest(
  path: string,
  overrides?: {
    kind?: RequestPermissionRequest['toolCall']['kind']
    toolCallId?: string
    rawInput?: unknown
    content?: RequestPermissionRequest['toolCall']['content']
    locations?: RequestPermissionRequest['toolCall']['locations']
  }
): RequestPermissionRequest {
  return {
    sessionId: 'hermes-1',
    toolCall: {
      toolCallId: overrides?.toolCallId ?? 'edit-approval-1',
      title: `Approve edit: ${path}`,
      kind: overrides?.kind ?? 'edit',
      status: 'pending',
      content: overrides?.content ?? [{ type: 'diff', path, oldText: null, newText: '<html/>' }],
      ...(overrides?.locations ? { locations: overrides.locations } : {}),
      rawInput:
        overrides && 'rawInput' in overrides
          ? overrides.rawInput
          : { tool: 'write_file', arguments: { path, content: '<html/>' } }
    },
    options: [
      { optionId: 'allow_once', name: 'Allow edit', kind: 'allow_once' },
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
    ]
  }
}

function hermesModeConfig(currentValue: string): SessionConfigOption[] {
  return [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue,
      options: [
        { value: 'ask', name: 'Ask' },
        { value: 'workspace_session', name: 'Accept edits' },
        { value: 'session', name: 'Full access' }
      ]
    }
  ]
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-scratch-edit-'))
  scratchRoot = join(root, 'chat-scratch')
  ownScratch = join(scratchRoot, '0123456789abcdef0123456789abcdef')
  siblingScratch = join(scratchRoot, 'fedcba9876543210fedcba9876543210')
  workspace = join(root, 'workspace')
  outsideDir = join(root, 'outside')
  await Promise.all(
    [ownScratch, siblingScratch, workspace, outsideDir].map((dir) =>
      mkdir(dir, { recursive: true })
    )
  )
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const checkOwn = (req: RequestPermissionRequest) =>
  isAcpEditInsideScratchFolder(req, { scratchFolder: ownScratch, cwd: workspace })

describe('isAcpEditInsideScratchFolder', () => {
  it('allows new and existing regular files strictly inside this chat scratch folder, including existing subdirectories', async () => {
    const existingSubdir = join(ownScratch, 'charts')
    await mkdir(existingSubdir, { recursive: true })
    const existingFile = join(ownScratch, 'existing.html')
    await writeFile(existingFile, '<h1>hi</h1>')

    for (const target of [
      join(ownScratch, 'chart.html'),
      join(ownScratch, 'assets', 'chart.html'),
      join(existingSubdir, 'latency.html'),
      existingFile
    ]) {
      expect(await checkOwn(editRequest(target))).toBe(true)
    }
    expect(
      await checkOwn(
        editRequest(existingFile, {
          rawInput: {
            tool: 'patch',
            arguments: { path: existingFile, old_string: 'hi', new_string: 'hello' }
          }
        })
      )
    ).toBe(true)
  })

  it('rejects sibling scratch folders, traversal, outside paths, non-edit tools, V4A/unknown shapes, and mismatches', async () => {
    const inside = join(ownScratch, 'chart.html')
    const cases: RequestPermissionRequest[] = [
      editRequest(join(siblingScratch, 'chart.html')),
      editRequest(`${ownScratch}/../fedcba9876543210fedcba9876543210/chart.html`),
      editRequest(`${ownScratch}/sub/../chart.html`),
      editRequest(join(workspace, 'index.ts')),
      editRequest(ownScratch),
      editRequest(join(ownScratch, '.GIT', 'config')),
      editRequest(join(ownScratch, '.ssh', 'authorized_keys')),
      editRequest(join(ownScratch, '.git.', 'config')),
      editRequest(inside, { kind: 'execute' }),
      editRequest(inside, {
        rawInput: {
          tool: 'patch',
          arguments: { patch: `*** Update File: ${join(outsideDir, 'pwn.txt')}\n` }
        }
      }),
      editRequest(inside, { rawInput: { tool: 'unknown_tool', arguments: { path: inside } } }),
      editRequest(inside, {
        rawInput: { tool: 'write_file', arguments: { path: join(outsideDir, 'evil.html') } }
      }),
      editRequest(inside, { locations: [{ path: join(outsideDir, 'evil.html') }] }),
      editRequest(inside, { content: [] })
    ]
    for (const req of cases) {
      expect(await checkOwn(req)).toBe(false)
    }
  })

  it('rejects hardlink write-throughs and symlink/junction escapes', async () => {
    const outsideFile = join(outsideDir, 'secret.txt')
    await writeFile(outsideFile, 'secret')

    const hardlink = join(ownScratch, 'hardlink.html')
    await link(outsideFile, hardlink)
    expect(await checkOwn(editRequest(hardlink))).toBe(false)

    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    const dirLink = join(ownScratch, 'linked-dir')
    await symlink(outsideDir, dirLink, linkType)
    expect(await checkOwn(editRequest(join(dirLink, 'secret.txt')))).toBe(false)
    expect(await checkOwn(editRequest(join(dirLink, 'new.html')))).toBe(false)

    const symlinkedScratch = join(scratchRoot, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    await symlink(outsideDir, symlinkedScratch, linkType)
    expect(
      await isAcpEditInsideScratchFolder(editRequest(join(symlinkedScratch, 'chart.html')), {
        scratchFolder: symlinkedScratch,
        cwd: workspace
      })
    ).toBe(false)

    if (process.platform !== 'win32') {
      const fileLink = join(ownScratch, 'escape.html')
      const danglingLink = join(ownScratch, 'dangling.html')
      await symlink(outsideFile, fileLink)
      await symlink(join(outsideDir, 'not-created.html'), danglingLink)
      expect(await checkOwn(editRequest(fileLink))).toBe(false)
      expect(await checkOwn(editRequest(danglingLink))).toBe(false)
    }
  })
})

describe('acpStructuredPermissionHandler scratch edit boundary', () => {
  it('auto-approves scratch edits only for deliverVisuals specs in confirmed accept-edits mode, and cancels when aborted', async () => {
    const promptsStub = {
      withdrawalGeneration: 0,
      handle: vi.fn(async () => PROMPTED)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads withdrawalGeneration and invokes handle.
    const prompts = promptsStub as unknown as AcpStructuredPrompts
    const makeHandler = (
      spec: typeof HERMES_LAUNCH_SPEC | typeof COPILOT_LAUNCH_SPEC,
      permission: 'accept-edits' | 'ask',
      modeValue?: string
    ) => {
      const options = new AcpStructuredOptions(spec.dialect)
      if (modeValue) {
        options.adoptConfigOptions(hermesModeConfig(modeValue))
      }
      const child = {
        lane: {},
        spec,
        cwd: workspace,
        visualsScratchFolder: ownScratch,
        options,
        ...acpLaunchPermission(spec, false, permission),
        turns: { acceptsRequests: true }
      }
      const handler = acpStructuredPermissionHandler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields.
        () => child as never,
        spec,
        prompts
      )
      return { child, handler }
    }

    const { child: acceptChild, handler: onAcceptEdits } = makeHandler(
      HERMES_LAUNCH_SPEC,
      'accept-edits',
      'workspace_session'
    )
    const ownReq = editRequest(join(ownScratch, 'chart.html'))
    expect(await onAcceptEdits(ownReq, context)).toEqual(ALLOW)
    expect(await onAcceptEdits(editRequest(join(siblingScratch, 'chart.html')), context)).toEqual(
      PROMPTED
    )
    expect(
      await onAcceptEdits(
        editRequest(join(ownScratch, 'chart.html'), { toolCallId: 'clarify-1' }),
        context
      )
    ).toEqual(PROMPTED)

    const aborted = new AbortController()
    aborted.abort()
    expect(await onAcceptEdits(ownReq, { id: 2, signal: aborted.signal })).toEqual(CANCELLED)

    promptsStub.handle.mockClear()
    const pending = onAcceptEdits(editRequest(join(workspace, 'outside.ts')), context)
    promptsStub.withdrawalGeneration += 1
    expect(await pending).toEqual(CANCELLED)
    expect(promptsStub.handle).not.toHaveBeenCalled()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nextAcpPermissionPickVersion only reads/keys the session object and permission field.
    nextAcpPermissionPickVersion(acceptChild as never, 'ask')
    expect(await onAcceptEdits(ownReq, context)).toEqual(PROMPTED)

    const { handler: onOther } = makeHandler(COPILOT_LAUNCH_SPEC, 'accept-edits')
    expect(await onOther(ownReq, context)).toEqual(PROMPTED)

    const { handler: onAsk } = makeHandler(HERMES_LAUNCH_SPEC, 'ask', 'ask')
    expect(await onAsk(ownReq, context)).toEqual(PROMPTED)
  })
})
