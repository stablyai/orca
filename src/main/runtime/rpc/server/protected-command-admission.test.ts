import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { classifyRuntimeLongPoll } from './runtime-rpc-long-poll'
import { RuntimeRpcRequestAdmission } from './runtime-rpc-request-admission'

class Admission extends RuntimeRpcRequestAdmission {
  admit(method: string, device?: string) {
    return this.admitLongPoll(
      classifyRuntimeLongPoll({ id: 'test', authToken: '', method }),
      device
    )
  }

  releaseReview() {
    this.releaseLongPoll('protected-command')
  }
}

it('preserves both browser reattachment limits under full review, ask and wait demand', async () => {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-admission-'))
  try {
    const admission = new Admission({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      methods: [],
      longPollCap: 4
    })
    const review = 'project.requestProtectedCommand'
    const attach = 'browser.clientHost.attach'
    expect(admission.admit(review)).toBeNull()
    expect(admission.admit(review)).toBeTruthy()
    expect(admission.admit('orchestration.ask')).toBeNull()
    expect(admission.admit('terminal.wait')).toBeNull()
    expect(admission.admit(attach, 'first')).toBeNull()
    expect(admission.admit(attach, 'first')).toBeTruthy()
    expect(admission.admit(attach, 'second')).toBeNull()
    admission.releaseReview()
    expect(admission.admit('terminal.wait')).toBeTruthy()
    expect(admission.admit(review)).toBeNull()
  } finally {
    await rm(userDataPath, { recursive: true, force: true })
  }
})
