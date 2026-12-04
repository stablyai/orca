import { describe, expect, it } from 'vitest'
import { createHwRunAdmission, hwRunProjectRef, type HwRunProjectState } from './hw-run-admission'

const actor = { issuer: 'https://login.example/realms/dot', subject: 'alfredo' }
const other = { ...actor, subject: 'someone-else' }
const receipt = { runId: 'run-1', taskId: 'task-1', dispatchId: 'dispatch-1' }
const ref = '56675f200ceefdc74d33f2f5ddffe30b8e6cc2fd9a022a57f9a48177edeff0d9'

function fixture() {
  let state: HwRunProjectState = 'active'
  let active = true
  const ids = ['native-repo', 'unapproved']
  return {
    admission: createHwRunAdmission({
      allowedPrincipal: actor,
      projectState: (_, id) => (active && id === 'native-repo' ? state : undefined),
      nativeRepoIds: () => ids,
      ownedJob: (id) =>
        id === 'own-job'
          ? { owner: actor, projectRef: ref, receipt }
          : { owner: other, projectRef: ref, receipt }
    }),
    ids,
    pause: () => {
      state = 'paused'
    },
    revoke: () => {
      active = false
    }
  }
}

describe('HW-run admission', () => {
  it('resolves only a unique approved reference for the allowed subject', async () => {
    const { admission, ids } = fixture()
    expect(hwRunProjectRef('native-repo')).toBe(ref)
    expect(await admission.start(actor, ref)).toBe('native-repo')
    expect(await admission.start(actor, 'native-repo')).toBeUndefined()
    expect(await admission.start(actor, hwRunProjectRef('unapproved'))).toBeUndefined()
    expect(await admission.start(other, ref)).toBeUndefined()
    ids.push('native-repo')
    expect(await admission.start(actor, ref)).toBeUndefined()
  })

  it('rechecks ownership, all receipt fields and current authorization', async () => {
    const { admission, pause, revoke } = fixture()
    expect(await admission.job(actor, 'cancel', 'own-job', receipt)).toEqual({
      nativeRepoId: 'native-repo',
      receipt
    })
    expect(await admission.job(actor, 'send', 'someone-elses-job', receipt)).toBeUndefined()
    for (const key of ['runId', 'taskId', 'dispatchId'] as const) {
      expect(
        await admission.job(actor, 'cancel', 'own-job', { ...receipt, [key]: 'other' })
      ).toBeUndefined()
    }
    pause()
    expect(await admission.start(actor, ref)).toBeUndefined()
    expect(await admission.job(actor, 'send', 'own-job', receipt)).toBeUndefined()
    expect((await admission.job(actor, 'result', 'own-job', receipt))?.receipt).toEqual(receipt)
    revoke()
    expect(await admission.job(actor, 'result', 'own-job', receipt)).toBeUndefined()
  })
})
