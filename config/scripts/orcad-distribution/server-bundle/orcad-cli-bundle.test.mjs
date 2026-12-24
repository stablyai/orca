import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, it } from 'vitest'
import { orcadTemplateCommonFilenames } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadStandaloneTemplateCommonFilenames } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts'
import { buildOrcadCli } from './orcad-entry-build.mjs'

it('ships the CLI dispatcher and its lazy CommonJS sibling together in both slot formats', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cli-'))
  try {
    const { metafile } = await buildOrcadCli(join(dir, 'index.js'))
    const entry = Object.values(metafile.outputs).find((output) =>
      output.entryPoint?.endsWith('src/cli/index.ts')
    )
    expect(entry.imports).toContainEqual({
      path: './cli-main.js',
      external: true,
      kind: 'require-call'
    })
    expect(Object.keys(entry.inputs).some((path) => path.endsWith('src/cli/cli-main.ts'))).toBe(
      false
    )
    const files = Object.keys(metafile.outputs).map((file) => `out/cli/${basename(file)}`)
    expect(files.sort()).toEqual(['out/cli/cli-main.js', 'out/cli/index.js'])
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
