import { describe, expect, it } from 'vitest'
import { decideFileExplorerReset } from './file-explorer-reset'

const W1 = '["W1","/p","local"]'
const W2 = '["W2","/p","local"]'
const owner = (workspace: string, followSymlinks: boolean): string =>
  JSON.stringify([workspace, followSymlinks])

describe('decideFileExplorerReset', () => {
  it('resets a workspace switch that also flips the folder-link policy once, as a switch', () => {
    expect(
      decideFileExplorerReset(
        { workspace: W1, owner: owner(W1, false) },
        { workspace: '["W2","/q","local"]', owner: owner('["W2","/q","local"]', true) }
      )
    ).toEqual({ kind: 'workspace', firstLoad: false })
  })

  it('resets a switch between two workspaces at the same path', () => {
    expect(
      decideFileExplorerReset(
        { workspace: W1, owner: owner(W1, false) },
        { workspace: W2, owner: owner(W2, false) }
      )
    ).toEqual({ kind: 'workspace', firstLoad: false })
  })

  it('relists for a policy flip alone and treats a cleared mount as a first load', () => {
    expect(
      decideFileExplorerReset(
        { workspace: W1, owner: owner(W1, false) },
        { workspace: W1, owner: owner(W1, true) }
      )
    ).toEqual({ kind: 'policy' })
    expect(
      decideFileExplorerReset(
        { workspace: null, owner: null },
        { workspace: W1, owner: owner(W1, false) }
      )
    ).toEqual({ kind: 'workspace', firstLoad: true })
  })
})
