import { afterEach, describe, expect, it } from 'vitest'
import {
  clearActiveWorkspaceFileDragForTest,
  hasWorkspaceFileDragType,
  readWorkspaceFileDragPaths,
  readWorkspaceFileDragSource,
  WORKSPACE_FILE_DRAG_SOURCE_MIME,
  WORKSPACE_FILE_PATHS_MIME,
  writeWorkspaceFileDragPaths,
  writeWorkspaceFileDragSource
} from './workspace-file-drag'
import { shellEscapePath } from '../../../../../shared/shell/launch/shell-path-quoting'

function createFakeDataTransfer(): Pick<DataTransfer, 'getData' | 'setData' | 'types'> {
  const store = new Map<string, string>()
  return {
    get types() {
      return [...store.keys()]
    },
    setData: (type: string, value: string) => {
      store.set(type, value)
    },
    getData: (type: string) => store.get(type) ?? ''
  }
}

describe('workspace file drag authentication boundary', () => {
  afterEach(() => {
    clearActiveWorkspaceFileDragForTest()
  })

  it('rejects forged MIME payloads that did not originate from an active internal drag', () => {
    const forged = createFakeDataTransfer()
    forged.setData(WORKSPACE_FILE_PATHS_MIME, JSON.stringify(['Write-Output', 'PWNED']))
    forged.setData(
      WORKSPACE_FILE_DRAG_SOURCE_MIME,
      JSON.stringify({ executionHostId: 'local', workspaceId: 'x', version: 1 })
    )

    expect(hasWorkspaceFileDragType(forged)).toBe(false)
    expect(readWorkspaceFileDragSource(forged)).toBeNull()
    expect(readWorkspaceFileDragPaths(forged)).toEqual({
      byteLength: 0,
      pathCount: 0,
      paths: [],
      status: 'accepted'
    })
  })

  it('accepts an active internal drag and invalidates its token once the drag ends', () => {
    const legitimate = createFakeDataTransfer()
    legitimate.setData(WORKSPACE_FILE_PATHS_MIME, JSON.stringify(['/repo/src/index.ts']))
    writeWorkspaceFileDragSource(legitimate, {
      executionHostId: 'local',
      workspaceId: 'wt-1'
    })

    expect(hasWorkspaceFileDragType(legitimate)).toBe(true)
    expect(readWorkspaceFileDragSource(legitimate)).toEqual({
      executionHostId: 'local',
      workspaceId: 'wt-1'
    })
    expect(readWorkspaceFileDragPaths(legitimate)).toMatchObject({
      status: 'accepted',
      paths: ['/repo/src/index.ts']
    })

    // Forged payload with wrong token is rejected even while a real internal drag is active.
    const spoofDuringActive = createFakeDataTransfer()
    spoofDuringActive.setData(WORKSPACE_FILE_PATHS_MIME, JSON.stringify(['whoami']))
    spoofDuringActive.setData(
      WORKSPACE_FILE_DRAG_SOURCE_MIME,
      JSON.stringify({ executionHostId: 'local', workspaceId: 'wt-1', version: 1, token: 'wrong' })
    )
    expect(readWorkspaceFileDragSource(spoofDuringActive)).toBeNull()
    expect(readWorkspaceFileDragPaths(spoofDuringActive)).toMatchObject({
      status: 'accepted',
      paths: []
    })

    // After dragend, replaying the previously captured legitimate payload is rejected.
    clearActiveWorkspaceFileDragForTest()
    expect(hasWorkspaceFileDragType(legitimate)).toBe(false)
    expect(readWorkspaceFileDragSource(legitimate)).toBeNull()
    expect(readWorkspaceFileDragPaths(legitimate)).toMatchObject({
      status: 'accepted',
      paths: []
    })
  })

  it('allows internal path drags even when source metadata is omitted, while keeping source null', () => {
    const internalMove = createFakeDataTransfer()
    writeWorkspaceFileDragPaths(internalMove, ['/repo/a.ts', '/repo/b.ts'], '/repo/a.ts')

    expect(hasWorkspaceFileDragType(internalMove)).toBe(true)
    expect(readWorkspaceFileDragSource(internalMove)).toBeNull()
    expect(readWorkspaceFileDragPaths(internalMove)).toMatchObject({
      status: 'accepted',
      paths: ['/repo/a.ts', '/repo/b.ts']
    })
  })

  it('escapes embedded double quotes for Windows shell paths', () => {
    expect(shellEscapePath('C:\\repo\\a" && calc.exe', 'windows')).toBe(
      '"C:\\repo\\a"" && calc.exe"'
    )
  })
})
