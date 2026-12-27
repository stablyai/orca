import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, it } from 'vitest'
import { orcadTemplateCommonFilenames } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadStandaloneTemplateCommonFilenames } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts'
import { buildOrcadCli } from './orcad-entry-build.mjs'

it('ships the CLI dispatcher and its lazy CommonJS siblings together in both slot formats', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cli-'))
  try {
    const { metafile } = await buildOrcadCli(join(dir, 'index.js'))
    const entry = Object.values(metafile.outputs).find((output) =>
      output.entryPoint?.endsWith('src/cli/index.ts')
    )
    for (const path of ['./cli-main.js', './cli-mcp.js']) {
      expect(entry.imports).toContainEqual({ path, external: true, kind: 'require-call' })
    }
    expect(Object.keys(entry.inputs).sort()).toEqual([
      entry.entryPoint,
      expect.stringMatching(/src\/shared\/errors\/error-message\.ts$/)
    ])
    const files = Object.keys(metafile.outputs).map((file) => `out/cli/${basename(file)}`)
    expect(files.sort()).toEqual(['out/cli/cli-main.js', 'out/cli/cli-mcp.js', 'out/cli/index.js'])
    for (const slot of [
      orcadTemplateCommonFilenames([]),
      orcadStandaloneTemplateCommonFilenames([])
    ]) {
      expect(slot).toEqual(expect.arrayContaining(files))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30000)
