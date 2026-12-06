import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, expect, it } from 'vitest'
import { createHwRunAdmission, hwRunProjectRef } from './hw-run-admission'
import { createHwRunSocket } from './hw-run-socket'

describe.skipIf(process.platform !== 'linux')('HW-run signed socket admission', () => {
  it('dispatches valid private requests once and refuses replays, forged callers and wrong receipts', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const wrongKey = generateKeyPairSync('ed25519').privateKey
    const actor = { issuer: 'https://login.example/realms/dot', subject: 'allowed-subject' }
    const ref = hwRunProjectRef('repo-1')
    const receipt = { runId: 'run-1', taskId: 'task-1', dispatchId: 'dispatch-1' }
    const admission = createHwRunAdmission({
      allowedPrincipal: actor,
      projectState: (_, repoId) => (repoId === 'repo-1' ? 'active' : undefined),
      nativeRepoIds: () => ['repo-1'],
      ownedJob: (jobId) =>
        jobId === 'job-1' ? { owner: actor, projectRef: ref, receipt } : undefined
    })
    const executions: string[] = []
    const server = createHwRunSocket({
      publicKey,
      admission,
      execute: async (request, repo) => {
        executions.push(`${request.op}:${repo}`)
        return { state: 'test-reached-adapter' }
      }
    })
    const dir = await mkdtemp(join(tmpdir(), 'orca-hwr-'))
    const path = join(dir, 'run.sock')
    server.listen(path)
    await once(server, 'listening')
    const request = {
      op: 'submit',
      actor,
      jobId: 'job-1',
      projectRef: ref,
      requestKey: 'once',
      description: 'test'
    }
    async function exchange(makeFrame: (challenge: Buffer) => string) {
      const socket = createConnection(path)
      const reader = createInterface({ input: socket, crlfDelay: Infinity })
      const lines = reader[Symbol.asyncIterator]()
      try {
        const challenge = await lines.next()
        if (challenge.done) {
          throw new Error('Missing socket challenge')
        }
        const first = JSON.parse(challenge.value)
        socket.write(`${makeFrame(Buffer.from(first.challenge, 'base64url'))}\n`)
        const response = await lines.next()
        if (response.done) {
          throw new Error('Missing socket response')
        }
        return JSON.parse(response.value)
      } finally {
        reader.close()
        socket.destroy()
      }
    }
    function signFrame(challenge: Buffer, value: unknown, key = privateKey) {
      const payload = Buffer.from(JSON.stringify(value))
      const proof = sign(
        null,
        Buffer.concat([Buffer.from('orca-hw-run-v1\0'), challenge, payload]),
        key
      )
      return JSON.stringify({
        payload: payload.toString('base64url'),
        signature: proof.toString('base64url')
      })
    }
    try {
      let usedFrame = ''
      expect(await exchange((challenge) => (usedFrame = signFrame(challenge, request)))).toEqual({
        ok: true,
        result: { state: 'test-reached-adapter' }
      })
      expect(await exchange(() => usedFrame)).toEqual({ ok: false })
      expect(await exchange((c) => signFrame(c, request, wrongKey))).toEqual({ ok: false })
      expect(
        await exchange((c) => signFrame(c, { ...request, actor: { ...actor, subject: 'other' } }))
      ).toEqual({ ok: false })
      expect(await exchange((c) => signFrame(c, { op: 'unsupported-method', actor }))).toEqual({
        ok: false
      })
      const cancel = { op: 'cancel', actor, jobId: 'job-1', receipt }
      expect(
        await exchange((c) =>
          signFrame(c, { ...cancel, receipt: { ...receipt, dispatchId: 'other' } })
        )
      ).toEqual({ ok: false })
      expect(await exchange((c) => signFrame(c, cancel))).toMatchObject({ ok: true })
      expect(executions).toEqual(['submit:repo-1', 'cancel:repo-1'])
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
      await rm(dir, { recursive: true, force: true })
    }
  })
})
