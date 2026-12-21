import { expect, it, vi } from 'vitest'
import type { Bot } from '../../../../src/shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE } from '../../../../src/shared/terminal/runtime-terminal-file-path'
import type { MobileFilePreviewRpcSender } from '../../files/preview/mobile-file-preview-operations'
import type { MobileFilePreviewHref } from '../../files/preview/mobile-file-preview-route'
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

it('opens outside-bot-folder host paths as terminalArtifact previews for owner comments', async () => {
  const seenParams: Record<string, unknown>[] = []
  const client: MobileFilePreviewRpcSender = {
    sendRequest: async (method, params) => {
      expect(method).toBe('files.resolveTerminalPath')
      const record = toRecord(params)
      seenParams.push(record)
      const pathText = String(record.pathText ?? '')
      if (pathText === '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html') {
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
      return {
        id: 'r3',
        ok: false,
        error: { code: 'unsupported', message: SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE }
      }
    }
  }

  const mock = open(
    '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html:12:4',
    'runtime:studio',
    client,
    { allowHostFiles: true }
  )
  await vi.waitFor(() => expect(mock.pushed).toHaveLength(1))
  expect(mock.toasts).toEqual([])
  expect(seenParams[0]).toEqual({
    worktree: 'id:bot-home',
    pathText: '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html',
    crossWorkspace: true
  })
  expect(seenParams[0]).not.toHaveProperty('existenceOnly')
  expect(mock.pushed[0]?.params).toEqual({
    hostId: 'host-1',
    executionHost: 'runtime:studio',
    worktreeId: 'bot-home',
    source: 'terminalArtifact',
    absolutePath: '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html',
    grantId: 'grant-mock-1',
    pathText: '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html',
    readOnly: '1',
    name: 'mock.html',
    line: '12',
    column: '4'
  })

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
})

it('keeps shared-bot teammates and Links chips confined with existenceOnly and never mints grants', async () => {
  const seenParams: Record<string, unknown>[] = []
  const client: MobileFilePreviewRpcSender = {
    sendRequest: async (_method, params) => {
      const record = toRecord(params)
      seenParams.push(record)
      return {
        id: 'r',
        ok: true,
        result: {
          worktree: 'bot-home',
          relativePath: null,
          absolutePath: String(record.pathText ?? ''),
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

  const teammate = open(
    '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html',
    undefined,
    client,
    { allowHostFiles: true, shareViewer }
  )
  await vi.waitFor(() => expect(teammate.toasts).toEqual(["{{path}} isn't in this bot's folder"]))
  expect(teammate.pushed).toEqual([])

  const linksChip = open(
    '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html',
    undefined,
    client
  )
  await vi.waitFor(() => expect(linksChip.toasts).toEqual(["{{path}} isn't in this bot's folder"]))
  expect(linksChip.pushed).toEqual([])

  expect(seenParams).toHaveLength(2)
  for (const params of seenParams) {
    expect(params).toMatchObject({ existenceOnly: true })
  }
})
