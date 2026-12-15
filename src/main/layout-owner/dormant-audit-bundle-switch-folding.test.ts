import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { TOPOD_COMMONJS_MODULE_OPTIONS } from '../../../config/scripts/topod-distribution/server-bundle/topod-entry-build.mjs'
import { TOPO_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'

const SWITCH_ENTRY = path.resolve(__dirname, '../../shared/workspace-layout/layout-owner-switch.ts')
const WEB_CONFIG_PATH = path.resolve(__dirname, '../../../config/vite.web.config.ts')

describe.runIf(!TOPO_LAYOUT_OWNER_IS_MAIN)(
  'switch-off parity: switch folding in shipped topod and web builds',
  () => {
    it('shipped topod bundle drops startup layout-owner reader (topo-layout-owner / TOPO_LAYOUT_OWNER_RESOLVED)', () => {
      expect(TOPO_LAYOUT_OWNER_IS_MAIN).toBe(false)
      const { outputFiles } = buildSync({
        ...TOPOD_COMMONJS_MODULE_OPTIONS,
        entryPoints: [SWITCH_ENTRY],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        minify: true,
        write: false
      })
      const code = outputFiles?.[0]?.text ?? ''
      expect(code).not.toContain('topo-layout-owner')
      expect(code).not.toContain('TOPO_LAYOUT_OWNER_RESOLVED')
    })

    it('shipped config/vite.web.config.ts drops startup layout-owner reader and folds TOPO_LAYOUT_OWNER_IS_MAIN', async () => {
      expect(TOPO_LAYOUT_OWNER_IS_MAIN).toBe(false)
      const loaded: unknown = await import(pathToFileURL(WEB_CONFIG_PATH).href)
      const webConfig =
        typeof loaded === 'object' && loaded !== null && 'default' in loaded
          ? loaded.default
          : undefined
      const rawDefine =
        typeof webConfig === 'object' && webConfig !== null && 'define' in webConfig
          ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reading Vite UserConfig.define map in build verification test.
            (webConfig.define as Record<string, string> | undefined)
          : undefined
      const { outputFiles } = buildSync({
        entryPoints: [SWITCH_ENTRY],
        bundle: true,
        platform: 'browser',
        format: 'esm',
        minify: true,
        define: rawDefine ?? {},
        write: false
      })
      const code = outputFiles?.[0]?.text ?? ''
      expect(code).not.toContain('topo-layout-owner')
      expect(code).not.toContain('TOPO_LAYOUT_OWNER_RESOLVED')
    })
  }
)
