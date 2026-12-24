import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, expect, it, vi } from 'vitest'
import { piRpcReloadOutcome } from '../rpc-reload-outcome'
import { getPiBackgroundWorkBridgeSource } from './rpc-background-work-bridge-source'

type Command = { handler: (args: string, ctx: unknown) => Promise<void> }

const folder = mkdtempSync(join(tmpdir(), 'orca-pi-bridge-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** Loads the bridge into a Pi that already has `existing` commands, up to its session start. */
async function startBridge(existing: { name: string; source: string }[]) {
  const file = join(folder, 'bridge.mjs')
  writeFileSync(file, getPiBackgroundWorkBridgeSource())
  const commands = new Map<string, Command>()
  const starts: ((event: unknown, ctx: unknown) => void)[] = []
  const { default: bridge } = await import(pathToFileURL(file).href)
  bridge({
    on: (event: string, handler: (event: unknown, ctx: unknown) => void) => {
      if (event === 'session_start') {
        starts.push(handler)
      }
    },
    getCommands: () => existing,
    registerCommand: (name: string, command: Command) => commands.set(name, command)
  })
  const atLoad = commands.size
  starts.forEach((start) => start({}, {}))
  return { atLoad, reload: commands.get('reload') }
}

it('registers /reload at session start, and never beside a reload command the user has', async () => {
  const bridge = await startBridge([{ name: 'other', source: 'extension' }])
  expect(bridge.atLoad).toBe(0)
  expect(bridge.reload).toBeDefined()
  expect((await startBridge([{ name: 'reload', source: 'extension' }])).reload).toBeUndefined()
})

it('reports a reload, a refusal and a failure as chat rows', async () => {
  const { reload } = await startBridge([])
  const run = async (idle: boolean, reloadPi: () => Promise<void>) => {
    let stale = false
    const frames: Record<string, unknown>[] = []
    const ui = {
      setStatus: (statusKey: string, statusText: string) =>
        frames.push({ id: 'f1', method: 'setStatus', statusKey, statusText })
    }
    await reload?.handler('', {
      get ui() {
        // As Pi: a reload leaves the old context unusable.
        if (stale) {
          throw new Error('This extension ctx is stale')
        }
        return ui
      },
      isIdle: () => idle,
      reload: () => {
        stale = true
        return reloadPi()
      }
    })
    expect(frames).toHaveLength(1)
    return piRpcReloadOutcome({ type: 'extension_ui_request', ...frames[0] })
  }
  const pi = vi.fn(async () => {})

  expect(await run(false, pi)).toMatchObject({
    reloaded: false,
    row: { body: { tone: 'warning' } }
  })
  expect(pi).not.toHaveBeenCalled()

  expect(await run(true, pi)).toMatchObject({ reloaded: true, row: { body: { tone: 'info' } } })
  expect(pi).toHaveBeenCalledTimes(1)

  expect(await run(true, () => Promise.reject(new Error('bad settings.json')))).toMatchObject({
    reloaded: false,
    row: { body: { text: 'Pi could not reload: bad settings.json' } }
  })
})
