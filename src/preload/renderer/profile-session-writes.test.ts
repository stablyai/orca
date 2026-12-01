import { expect, it, vi } from 'vitest'
import {
  holdProfileSessionWrites,
  invokeProfileSessionWrite,
  resumeProfileSessionWrites
} from './profile-session-writes'

vi.mock('electron', () => ({
  ipcRenderer: {
    sendSync: () => ({ profileId: 'a', generation: 'one' }),
    invoke: async () => 'saved'
  }
}))

it('does not reopen writes for an unrelated cancellation or an obsolete request', async () => {
  await holdProfileSessionWrites('old')
  resumeProfileSessionWrites('old')
  await holdProfileSessionWrites('new')
  resumeProfileSessionWrites('old')
  resumeProfileSessionWrites('updater')
  try {
    await expect(invokeProfileSessionWrite('session:set')).rejects.toThrow(
      'profile_session_writes_held'
    )
  } finally {
    resumeProfileSessionWrites('new')
  }
  await expect(invokeProfileSessionWrite('session:set')).resolves.toBe('saved')
})
