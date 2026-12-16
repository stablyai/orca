import { expect, it } from 'vitest'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import { noteAgyDirectLoginChanged } from './agy-direct-login-revision'
import {
  captureRestartAccount,
  duringAccountSelection,
  noteRestartAuthChange
} from './agy-restart-selection'

it('checks only the login used by the restart and refuses a switch before vault publication', async () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  const direct = captureRestartAccount()
  await duringAccountSelection(async () => {
    expect(direct('')).toBe(false)
    expect(direct(undefined)).toBe(true)
  })
  expect(direct('')).toBe(true)
  noteAgyDirectLoginChanged()
  expect(direct('')).toBe(false)
  const foreign = captureRestartAccount()
  AGY_HOST_SELECTION.note({ selectedAccountId: 'saved', accounts: [] })
  try {
    expect(foreign(undefined)).toBe(true)
    const saved = captureRestartAccount()
    noteRestartAuthChange('key')
    expect(foreign(undefined)).toBe(false)
    expect(saved('saved')).toBe(true)
    noteRestartAuthChange('method')
    expect(saved('saved')).toBe(false)
  } finally {
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})
