import { beforeEach, describe, expect, it } from 'vitest'
import { noteWslBridgeProjectOpened, useWslBridgeOpenedDistros } from './wsl-bridge-opened-distros'

describe('noteWslBridgeProjectOpened', () => {
  beforeEach(() => useWslBridgeOpenedDistros.setState({ opened: new Set(), openedAt: 0 }))

  it('marks the distro of a bridge project, but not of a Windows-drive path inside it', () => {
    noteWslBridgeProjectOpened('\\\\wsl.localhost\\Debian\\mnt\\c\\src\\app')
    noteWslBridgeProjectOpened('C:\\src\\app')
    expect(useWslBridgeOpenedDistros.getState().opened).toEqual(new Set())
    noteWslBridgeProjectOpened('\\\\wsl.localhost\\Ubuntu\\home\\u\\app')
    expect(useWslBridgeOpenedDistros.getState().opened).toEqual(new Set(['ubuntu']))
  })
})
