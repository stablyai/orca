import { describe, expect, it } from 'vitest'
import {
  createWarningFields,
  createWarningNote
} from '../../shared/worktree/creation/create-warning-details'
import { launchWarningFields, workspaceCreateLaunchWarningFields } from './agent-launch-warnings'

describe('agent launch warnings', () => {
  it('drops all details when any joined part is untyped', () => {
    expect(
      launchWarningFields(createWarningFields(createWarningNote('Typed.')), {
        warning: 'Untyped surface text.'
      })
    ).toEqual({ warning: 'Typed. Also untyped surface text.' })
    expect(
      workspaceCreateLaunchWarningFields({
        warning: 'Older host text.',
        warnings: [{ message: 'Parent workspace was not found.' }]
      })
    ).toEqual({ warning: 'Older host text. Also parent workspace was not found.' })
  })
})
