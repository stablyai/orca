import { describe, expect, it } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '../../shared/worktree/id'
import {
  createWarningFields,
  createWarningNote
} from '../../shared/worktree/creation/create-warning-details'
import { readCreateWarningItems } from '../../shared/worktree/creation/create-warning-details-schema'
import { withFolderSetupSupportWarning } from './folder-setup-support-warning'

const UNSUPPORTED =
  'Setup did not run: this host runs an older Orca without folder workspace setup. Update Orca on that host to run it.'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the warning only calls `status.get`.
const olderHost = {
  call: async () => ({ result: { capabilities: [] } })
} as unknown as RuntimeClient

const worktree = { id: `repo1${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}instance1` }
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

describe('withFolderSetupSupportWarning', () => {
  it('prints --json whose details are bound to exactly the joined warning, or absent', async () => {
    const bound = createWarningFields(createWarningNote('Copied 2 of 3 include paths.'))
    const joined = asJson(
      await withFolderSetupSupportWarning(olderHost, { worktree, ...bound }, { runHooks: true })
    )
    expect(joined).toEqual({
      worktree,
      warning: `Copied 2 of 3 include paths. ${UNSUPPORTED}`,
      warningDetails: {
        boundWarning: `Copied 2 of 3 include paths. ${UNSUPPORTED}`,
        items: [
          { kind: 'note', text: 'Copied 2 of 3 include paths.' },
          { kind: 'note', text: UNSUPPORTED }
        ]
      }
    })
    expect(readCreateWarningItems(joined)).toHaveLength(2)

    // Text from a host that sent no details is never re-typed, so no details are printed.
    const untyped = asJson(
      await withFolderSetupSupportWarning(
        olderHost,
        { worktree, warning: 'Older text.' },
        { runHooks: true }
      )
    )
    expect(untyped).toEqual({ worktree, warning: `Older text. ${UNSUPPORTED}` })

    // Stale details for a different warning are dropped, not forwarded.
    const stale = asJson(
      await withFolderSetupSupportWarning(
        olderHost,
        { worktree, warning: 'Changed.', warningDetails: bound.warningDetails },
        { runHooks: true }
      )
    )
    expect(stale).toEqual({ worktree, warning: `Changed. ${UNSUPPORTED}` })
  })
})
