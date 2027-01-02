import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { stageStartupCommand } from '#shared/shell/launch/startup-command-staging'
import { parseOrcaYaml } from '#shared/workspace-setup/orca-yaml'
import { createWorktreeDefaultTabTerminals } from './runtime-worktree-terminal-provisioning'

// Catches a secret leaking into the shell's history file.
it('keeps a default tab command out of the shell history only when orca.yaml starts it with a space', async () => {
  const tabs = parseOrcaYaml(`defaultTabs:
  - command: " export TOKEN=a\\nserve"
  - command: |2-
       export TOKEN=b
      serve
  - command: |
      export PORT=c
      serve
`)?.defaultTabs
  const directory = mkdtempSync(join(tmpdir(), 'orca-default-tab-history-'))
  const scripts: string[] = []
  try {
    await createWorktreeDefaultTabTerminals(
      {
        canSpawn: () => true,
        createTerminal: async (_selector, { command, userWroteCommand }) => {
          stageStartupCommand({
            command: command ?? '',
            userWroteCommand,
            shellPath: '/bin/zsh',
            platform: 'linux',
            directory
          })
          const [name] = readdirSync(directory)
          scripts.push(readFileSync(join(directory, name), 'utf8').split('\n').slice(1).join('\n'))
          rmSync(join(directory, name))
          return { handle: 'terminal' }
        },
        setTabTitle: async () => {},
        setTabColor: async () => {},
        getPtyId: () => undefined,
        recordSetupCompletionToken: () => {}
      },
      'id:worktree',
      'worktree',
      { tabs: tabs ?? [], runCommands: true }
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  expect(scripts).toEqual([
    'export TOKEN=a\nserve\n',
    'export TOKEN=b\nserve\n',
    "print -rs -- 'export PORT=c\nserve'\nexport PORT=c\nserve\n"
  ])
})
