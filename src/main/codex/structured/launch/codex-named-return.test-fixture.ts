import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { createCodexAuthJson } from '../../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { isLaunchAccountFenced } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import * as rollouts from '../../history/rollouts/codex-store-rollout'
import * as resume from '../../history/resume/codex-legacy-session-resume'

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

export async function checkInterruptedMove(
  source: string,
  target: string,
  rollout: string,
  contents: string,
  start: (current: () => boolean) => Promise<unknown>
) {
  const branch = rollout.replace('.jsonl', '_01a1873b-dd61-7641-926c-60dddd810888.jsonl')
  await writeFile(join(source, branch), 'rewound')
  let current = true
  const install = resume.prepareCodexAccountRestartResume
  const first = vi
    .spyOn(resume, 'prepareCodexAccountRestartResume')
    .mockImplementationOnce(async (args) => {
      const home = await install(args)
      current = false
      return home
    })
  try {
    await expect(start(() => current)).rejects.toSatisfy(isLaunchAccountFenced)
    expect(await readFile(join(target, rollout), 'utf8')).toBe(contents)
    await expect(readFile(join(target, branch))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    first.mockRestore()
  }
}
