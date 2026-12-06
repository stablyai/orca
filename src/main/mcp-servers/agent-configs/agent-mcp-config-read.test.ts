import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readAgentProjectMcpServerNames } from './agent-mcp-config-read'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('the server names an agent’s project files define', () => {
  it('leaves out a Codex table that only switches a server on', async () => {
    const project = mkdtempSync(join(tmpdir(), 'project-names-'))
    dirs.push(project)
    mkdirSync(join(project, '.codex'))
    // A Move took the user-level entry; the project's `enabled = true` is all that's left here.
    writeFileSync(
      join(project, '.codex', 'config.toml'),
      '[mcp_servers.planer]\nenabled = true\n\n[mcp_servers.other]\ncommand = "other-mcp"\n'
    )
    expect(await readAgentProjectMcpServerNames('codex', project)).toEqual(new Set(['other']))
  })
})
