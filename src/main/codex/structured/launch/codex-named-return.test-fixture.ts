import { mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { expect, vi } from 'vitest'
import { createCodexAuthJson } from '../../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { isLaunchAccountFenced } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import * as rollouts from '../../history/rollouts/codex-store-rollout'
import * as staging from '../../history/rollouts/codex-rollout-staged-copy'

export async function changeLoginDuringLookup(
  c: string,
  rollout: string,
  start: () => Promise<unknown>
) {
  const find = rollouts.findCodexStoreRollout
  const lookup = vi
    .spyOn(rollouts, 'findCodexStoreRollout')
    .mockImplementationOnce(async (...args) => {
      const path = await find(...args)
      const other = createCodexAuthJson('other@synthetic.test', 'C', 'swap')
      await writeFile(join(c, 'auth.json'), other)
      return path
    })
  await expect(start()).rejects.toSatisfy(isLaunchAccountFenced)
  lookup.mockRestore()
  await expect(readFile(join(c, rollout))).rejects.toMatchObject({ code: 'ENOENT' })
}

export async function checkNamedReturn(
  a: string,
  c: string,
  rollout: string,
  contents: string,
  start: (current: () => boolean) => Promise<{ env?: NodeJS.ProcessEnv }>
) {
  const target = join(a, rollout)
  const source = join(c, rollout)
  const auth = join(a, 'auth.json')
  const original = await readFile(auth)
  const history = `${contents}{"message":"C"}\n`
  await mkdir(join(a, 'thread-writer-locks'), { recursive: true })
  await rm(source)
  await writeFile(source, history)
  const file = await open(target)
  const proto = Object.getPrototypeOf(file)
  await file.close()
  const read = proto.read
  const stage = staging.stageRolloutCopy
  for (const step of ['compare', 'stage', 'rename']) {
    for (const reason of ['login', 'cancel']) {
      let interrupted = false
      let current = true
      const interrupt = async () => {
        interrupted = true
        if (reason === 'cancel') {
          current = false
        } else {
          await writeFile(auth, createCodexAuthJson('other@synthetic.test', 'A', 'swap'))
        }
      }
      const reads = vi.spyOn(proto, 'read').mockImplementation(async function (
        this: unknown,
        ...args: unknown[]
      ) {
        const result = await read.apply(this, args)
        if (
          step === 'compare' &&
          !interrupted &&
          Buffer.isBuffer(args[0]) &&
          args[0].toString() === contents
        ) {
          await interrupt()
        }
        return result
      })
      const copies = vi.spyOn(staging, 'stageRolloutCopy').mockImplementation(async (...args) => {
        if (step === 'stage') {
          await interrupt()
        }
        await stage(...args)
        if (step === 'rename') {
          await interrupt()
        }
      })
      try {
        await expect(
          start(() => current),
          `${step} ${reason}`
        ).rejects.toThrow()
        expect(interrupted).toBe(true)
        if (step === 'compare') {
          expect(copies).not.toHaveBeenCalled()
        }
        expect(await readFile(target, 'utf8')).toBe(contents)
        expect(await readdir(dirname(target))).toEqual([basename(target)])
      } finally {
        copies.mockRestore()
        reads.mockRestore()
        await writeFile(auth, original)
      }
    }
  }
  expect((await start(() => true)).env?.CODEX_HOME).toBe(a)
  expect(await readFile(target, 'utf8')).toBe(history)
}
