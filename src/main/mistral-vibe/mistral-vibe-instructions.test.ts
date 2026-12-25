import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { acpLaunchInstructions } from '../acp/launch/acp-instructions'
import { MISTRAL_VIBE_LAUNCH_SPEC } from './mistral-vibe-acp-launch-spec'

it("gives Vibe a bot's own skills by link and never deletes them with its folder", async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-vibe-instructions-'))
  const skill = join(root, 'bot', 'skills', 'prune')
  try {
    await mkdir(skill, { recursive: true })
    await writeFile(join(skill, 'SKILL.md'), 'Cut above a bud.')
    const launch = (text: string | null) =>
      acpLaunchInstructions(MISTRAL_VIBE_LAUNCH_SPEC, root, {
        sessionId: 'chat-1',
        text,
        env: {},
        cwd: root,
        ownSkills: async () => [skill]
      })
    const first = await launch('You are the gardener.')
    // A worker in the bot's home can have no instructions, but still needs its skills.
    const second = await launch(null)
    if (!first?.directory || !second?.directory) {
      throw new Error('no instruction folder')
    }
    expect(await readFile(join(first.directory, 'AGENTS.md'), 'utf8')).toContain(
      'You are the gardener.'
    )

    // Releasing the old launch must leave the one that replaced it, and the bot's files, alone.
    await first.release?.()
    await expect(readdir(first.directory)).rejects.toThrow('ENOENT')
    const linked = join(second.directory, '.agents', 'skills', 'prune', 'SKILL.md')
    expect(await readFile(linked, 'utf8')).toBe('Cut above a bud.')
    await second.release?.()
    expect(await readFile(join(skill, 'SKILL.md'), 'utf8')).toBe('Cut above a bud.')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
