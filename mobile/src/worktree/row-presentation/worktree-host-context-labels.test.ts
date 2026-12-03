import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { getTranslatedHostContextLabel } from './worktree-host-context-labels'

const t = (key: string) => `<${key}>`

describe('getTranslatedHostContextLabel', () => {
  it("translates only this computer's built-in name", () => {
    const local = LOCAL_EXECUTION_HOST_ID
    const ssh = toSshExecutionHostId('Local Mac')
    expect(getTranslatedHostContextLabel(local, { hostPlatform: 'darwin' }, t)).toBe(
      '<hostScreen.workspaceOptionsSheet.localMac>'
    )
    expect(getTranslatedHostContextLabel(local, { hostPlatform: 'win32' }, t)).toBe(
      '<hostScreen.workspaceOptionsSheet.localWindows>'
    )
    expect(getTranslatedHostContextLabel(local, { hostPlatform: 'linux' }, t)).toBe(
      '<hostScreen.workspaceOptionsSheet.localLinux>'
    )
    expect(getTranslatedHostContextLabel(local, { hostPlatform: null }, t)).toBe(
      '<hostScreen.workspaceOptionsSheet.thisComputer>'
    )
    const hostLabelById = new Map([[local, 'Local Mac']])
    expect(getTranslatedHostContextLabel(local, { hostLabelById, hostPlatform: 'darwin' }, t)).toBe(
      'Local Mac'
    )
    expect(getTranslatedHostContextLabel(ssh, { hostPlatform: 'darwin' }, t)).toBe('Local Mac')
  })
})
