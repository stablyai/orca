import { afterEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import * as promptEditor from '../../../providers/foreground/prompt-editor'
import * as sharedServerPane from '../../../codex/configuration/shared-server/codex-shared-server-pane'
import * as sharedServerFix from '../../../codex/configuration/shared-server/codex-shared-server-fix'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import {
  noopPtyIpcSurface,
  setPtyHostBindings
} from '../../../runtime/terminal/pty/pty-host-bindings'
import { installPtyCodexSharedServerIpcHandler } from './codex-shared-server'

const previous = getLocalPtyProvider()
afterEach(() => {
  setLocalPtyProvider(previous)
  setPtyHostBindings({ ipc: noopPtyIpcSurface })
  vi.restoreAllMocks()
})

// Each pane listing every terminal makes 50 panes read 2500 rows.
it('reads one row per pane and still finds each pane its own root process', async () => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, args: { id: string }) => unknown>()
  setPtyHostBindings({
    ipc: { ...noopPtyIpcSurface, handle: (channel, run) => void handlers.set(channel, run) }
  })
  const panes = Array.from({ length: 50 }, (_, i) => ({
    id: `p${i}`,
    rootProcessId: 100 + i,
    cwd: '',
    title: ''
  }))
  let rows = 0
  vi.spyOn(previous, 'listProcesses').mockImplementation(async (opts) => {
    const listed = opts?.targetOwnerOnly
      ? panes.filter(({ id }) => opts.ptyIds?.includes(id))
      : panes
    rows += listed.length
    return listed
  })
  const editor = vi.spyOn(promptEditor, 'isPromptEditorOpen').mockResolvedValue(true)
  const server = vi.spyOn(sharedServerPane, 'findPaneCodexOnSharedServer').mockResolvedValue(null)
  vi.spyOn(sharedServerPane, 'resolveCodexPaneHome').mockReturnValue('/home')
  vi.spyOn(sharedServerFix, 'stopCodexSharedServer').mockResolvedValue(true)
  installPtyCodexSharedServerIpcHandler({ getLocalPtyProviderStartupPromise: () => undefined })
  const ask = (channel: string, id: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers never read the event.
    handlers.get(channel)!({} as IpcMainInvokeEvent, { id })

  await Promise.all(panes.map(({ id }) => ask('pty:isPromptEditorOpen', id)))
  expect(rows).toBe(50)
  expect(editor.mock.calls).toEqual(panes.map((pane) => [pane.rootProcessId]))
  expect(await ask('pty:isCodexOnSharedServer', 'p7')).toEqual({ joined: false })
  expect(server).toHaveBeenCalledWith('p7', 107)
  expect(await ask('pty:stopCodexSharedServer', 'p7')).toBe(true)
  expect(await ask('pty:stopCodexSharedServer', 'gone')).toBe(false)
})
