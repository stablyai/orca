import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { adoptedRunOptions } from './adopted-run-options'

// Started from Settings instead, the chat could edit and run what its terminal asked about.
it('gives a moved conversation no more access than its terminal had, on its own model', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-adopted-'))
  const path = join(folder, 'conversation.jsonl')
  const settings = { model: 'claude-sonnet-5-6', effort: 'high', permissionMode: 'full-access' }
  try {
    const claude = [
      { type: 'permission-mode', permissionMode: 'bypassPermissions' },
      { type: 'assistant', effort: 'low', message: { model: 'claude-haiku-5-5' } },
      { type: 'permission-mode', permissionMode: 'default' },
      { type: 'assistant', message: { model: '<synthetic>' } }
    ]
    await writeFile(path, claude.map((row) => JSON.stringify(row)).join('\n'))
    expect(await adoptedRunOptions('claude', path, settings)).toEqual({
      model: 'claude-haiku-5-5',
      effort: 'low',
      permissionMode: 'ask'
    })

    const codex = {
      type: 'turn_context',
      payload: {
        model: 'gpt-5.4',
        approval_policy: 'never',
        sandbox_policy: { type: 'danger-full-access' }
      }
    }
    await writeFile(path, JSON.stringify(codex))
    expect(await adoptedRunOptions('codex', path, { ...settings, permissionMode: 'ask' })).toEqual({
      model: 'gpt-5.4',
      permissionMode: 'ask'
    })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
