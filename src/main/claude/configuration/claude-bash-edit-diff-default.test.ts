import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { claudeBashEditDiffDefaultEnv } from './claude-bash-edit-diff-default'

it('turns the Bash diff off unless the user chose it by env or setting', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-bash-edit-diff-'))
  try {
    expect(await claudeBashEditDiffDefaultEnv({}, dir)).toEqual({ CLAUDE_CODE_BASH_EDIT_DIFF: '0' })
    expect(await claudeBashEditDiffDefaultEnv({ CLAUDE_CODE_BASH_EDIT_DIFF: '1' }, dir)).toEqual({})

    await writeFile(join(dir, 'settings.json'), '{\n  "bashEditDiffEnabled": true\n}')
    expect(await claudeBashEditDiffDefaultEnv({}, dir)).toEqual({})
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
