import { describe, expect, it } from 'vitest'
import { START_MINIMIZED_ARG } from '../../../shared/app-lifecycle/launch/start-minimized-argv'
import {
  getWindowsLaunchAtLogin,
  setWindowsLaunchAtLogin,
  type ElectronLoginItemsAdapter
} from './windows-launch-at-login'

type RunEntry = Electron.LaunchItems

const currentExe = 'C:\\Users\\Alice\\Orca\\Orca.exe'
const otherExe = 'C:\\Program Files\\Orca\\Orca.exe'
const currentName = 'Orca launch at login: C:\\Users\\Alice\\Orca\\Orca.exe'
const defaultName = 'com.stablyai.orca'

function samePath(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}

function createRunRegistry(initial: RunEntry[], failWrites = false) {
  const entries = initial.map((entry) => ({ ...entry, args: [...entry.args] }))
  const adapter: ElectronLoginItemsAdapter = {
    getLoginItemSettings: (options) => {
      const matching = entries.filter((entry) => samePath(entry.path, options?.path ?? ''))
      const legacy = matching.find((entry) => entry.scope === 'user' && entry.name === defaultName)
      return {
        openAtLogin:
          legacy !== undefined &&
          legacy.path === options?.path &&
          JSON.stringify(legacy.args) === JSON.stringify(options?.args ?? []),
        executableWillLaunchAtLogin: matching.some((entry) => entry.enabled),
        launchItems: matching.map((entry) => ({ ...entry, args: [...entry.args] }))
      }
    },
    setLoginItemSettings: (settings) => {
      const name = settings.name ?? defaultName
      const index = entries.findIndex(
        (entry) => entry.scope === 'user' && entry.name.toLowerCase() === name.toLowerCase()
      )
      if (settings.openAtLogin && failWrites) {
        return
      }
      if (index !== -1) {
        entries.splice(index, 1)
      }
      if (settings.openAtLogin) {
        entries.push({
          name,
          path: settings.path ?? '',
          args: [...(settings.args ?? [])],
          scope: 'user',
          enabled: settings.enabled ?? true
        })
      }
    }
  }
  return { adapter, entries }
}

function userEntry(name: string, args: string[] = [], enabled = true): RunEntry {
  return { name, path: currentExe, args, enabled, scope: 'user' }
}

describe('Windows login startup registrations', () => {
  it('shows Off when Task Manager disabled an otherwise matching Run command', () => {
    const { adapter } = createRunRegistry([userEntry(defaultName, [START_MINIMIZED_ARG], false)])

    expect(getWindowsLaunchAtLogin(currentExe, adapter)).toEqual({
      openAtLogin: false,
      startMinimized: false
    })
  })

  it('reports an active machine registration as administrator-managed', () => {
    const entry = { ...userEntry('Organization startup'), scope: 'machine' as const }
    const { adapter, entries } = createRunRegistry([entry])

    expect(getWindowsLaunchAtLogin(currentExe, adapter)).toEqual({
      openAtLogin: true,
      startMinimized: false,
      notice: 'managed-by-system'
    })
    expect(() => setWindowsLaunchAtLogin(currentExe, adapter, false, false)).toThrow(
      'Login startup is managed by an administrator.'
    )
    expect(entries).toEqual([entry])
  })

  it('does not claim minimized startup while an approved normal command also exists', () => {
    const { adapter } = createRunRegistry([
      userEntry('Custom normal startup'),
      userEntry(defaultName, [START_MINIMIZED_ARG])
    ])

    expect(getWindowsLaunchAtLogin(currentExe, adapter)).toEqual({
      openAtLogin: true,
      startMinimized: false,
      notice: 'conflicting-entries'
    })
  })

  it('keeps both installations registered when the new installation write fails', () => {
    const original = [
      { ...userEntry(defaultName), path: otherExe },
      userEntry('Existing current startup')
    ]
    const { adapter, entries } = createRunRegistry(original, true)

    expect(() => setWindowsLaunchAtLogin(currentExe, adapter, true, true)).toThrow(
      'Could not register launch at login.'
    )
    expect(entries).toEqual(original)
  })

  it('reconciles this executable by name without changing a different installation', () => {
    const other = { ...userEntry(defaultName), path: otherExe }
    const { adapter, entries } = createRunRegistry([
      other,
      userEntry('Custom normal startup'),
      userEntry('Disabled legacy startup', [], false)
    ])

    setWindowsLaunchAtLogin(currentExe, adapter, true, true)

    expect(entries).toEqual([other, userEntry(currentName, [START_MINIMIZED_ARG])])
    expect(getWindowsLaunchAtLogin(currentExe, adapter)).toEqual({
      openAtLogin: true,
      startMinimized: true
    })

    setWindowsLaunchAtLogin(currentExe, adapter, true, false)
    expect(entries).toEqual([other, userEntry(currentName)])
    expect(getWindowsLaunchAtLogin(currentExe, adapter)).toEqual({
      openAtLogin: true,
      startMinimized: false
    })

    setWindowsLaunchAtLogin(currentExe, adapter, false, false)
    expect(entries).toEqual([other])
    expect(getWindowsLaunchAtLogin(currentExe, adapter)).toEqual({
      openAtLogin: false,
      startMinimized: false
    })
  })
})
