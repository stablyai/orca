import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, it } from 'vitest'
import { agentModelCatalogInputStamp } from './agent-model-catalog-input-stamp'

it('invalidates the catalog stamp when the runnable CLI behind a same-named directory changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-catalog-path-'))
  try {
    const command = 'fixture-agent'
    const windows = process.platform === 'win32'
    const fileName = windows ? `${command}.cmd` : command
    const firstBin = join(root, 'first')
    const secondBin = join(root, 'second')
    const executable = join(secondBin, fileName)
    await mkdir(join(firstBin, fileName), { recursive: true })
    await mkdir(secondBin)
    await writeFile(executable, windows ? '@echo v1\r\n' : '#!/bin/sh\necho v1\n', { mode: 0o755 })

    const input = { command, cwd: root, env: { PATH: [firstBin, secondBin].join(delimiter) } }
    const previous = await agentModelCatalogInputStamp(input)
    await writeFile(executable, windows ? '@echo v2-updated\r\n' : '#!/bin/sh\necho v2-updated\n')

    const updated = await agentModelCatalogInputStamp(input)
    expect(updated).not.toBe(previous)
    expect(updated).toBe(await agentModelCatalogInputStamp({ ...input, command: executable }))

    const scoped = {
      ...input,
      env: { ...input.env, OPENAI_API_KEY: 'fixture-value', OPENCODE_CONFIG_CONTENT: '{}' }
    }
    const stamp = await agentModelCatalogInputStamp(scoped)
    expect(stamp).toMatch(/^[0-9a-f]{64}$/)
    expect(
      await agentModelCatalogInputStamp({
        ...scoped,
        env: { ...scoped.env, OPENAI_API_KEY: 'changed-fixture' }
      })
    ).not.toBe(stamp)
    expect(
      await agentModelCatalogInputStamp({
        ...scoped,
        env: { ...scoped.env, OPENCODE_CONFIG_CONTENT: '{"disabled_providers":["openai"]}' }
      })
    ).not.toBe(stamp)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('resolves relative configFiles and credentialFiles against input.cwd', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-catalog-rel-files-'))
  try {
    const command = join(root, process.platform === 'win32' ? 'agent.cmd' : 'agent')
    const workspace = join(root, 'workspace')
    const configPath = join(workspace, 'config', 'settings.json')
    const credPath = join(workspace, 'creds', 'token.json')
    await mkdir(join(workspace, 'config'), { recursive: true })
    await mkdir(join(workspace, 'creds'), { recursive: true })
    await writeFile(command, '', { mode: 0o755 })
    await writeFile(configPath, '{"v":1}')
    await writeFile(credPath, '{"token":"a"}')

    const relativeStamp = await agentModelCatalogInputStamp({
      command,
      cwd: workspace,
      env: {},
      configFiles: ['./config/settings.json'],
      credentialFiles: ['./creds/token.json']
    })
    const absoluteStamp = await agentModelCatalogInputStamp({
      command,
      cwd: workspace,
      env: {},
      configFiles: [configPath],
      credentialFiles: [credPath]
    })
    expect(relativeStamp).toBe(absoluteStamp)

    await writeFile(configPath, '{"v":2}')
    const afterConfigEdit = await agentModelCatalogInputStamp({
      command,
      cwd: workspace,
      env: {},
      configFiles: ['./config/settings.json'],
      credentialFiles: ['./creds/token.json']
    })
    expect(afterConfigEdit).not.toBe(relativeStamp)

    await writeFile(credPath, '{"token":"b-updated"}')
    const afterCredEdit = await agentModelCatalogInputStamp({
      command,
      cwd: workspace,
      env: {},
      configFiles: ['./config/settings.json'],
      credentialFiles: ['./creds/token.json']
    })
    expect(afterCredEdit).not.toBe(afterConfigEdit)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
