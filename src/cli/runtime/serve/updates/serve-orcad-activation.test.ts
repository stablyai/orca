import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('supervised server update runtime packaging', () => {
  it('builds and unpacks the plain-Node runtime entry', async () => {
    const entry = 'managed-server/orcad-serve-update-runtime'
    const repoRoot = resolve(__dirname, '../../../../..')
    const [cliMainEntries, builderConfig] = await Promise.all([
      readFile(resolve(repoRoot, 'config/build-plugins/cli-main-entry-names.ts'), 'utf8'),
      readFile(resolve(repoRoot, 'config/electron-builder.config.cjs'), 'utf8')
    ])
    expect(cliMainEntries).toContain(`'${entry}'`)
    expect(builderConfig.match(/asarUnpack: \[([\s\S]+?)\n {2}\]/)?.[1]).toContain(
      `'out/main/${entry}.js'`
    )
  })
})
