import { describe, expect, it } from 'vitest'
import { createPluginSourceModuleCompiler } from './plugin-frame-module-transform'

describe('createPluginSourceModuleCompiler quote-safe rewrite', () => {
  it('replaces single-quoted import specifiers with valid JSON strings when the resolved path contains an apostrophe', async () => {
    const source = `import x from './it\\'s'\nexport default x\n`
    const start = source.indexOf('./it')
    const end = source.indexOf("'", start)
    const compile = createPluginSourceModuleCompiler({
      transpile: async () => ({
        ok: true,
        code: source,
        mappings: '',
        imports: [{ specifier: "./it's", start, end }]
      })
    })

    const compiled = await compile({
      relativePath: 'index.ts',
      bytes: new TextEncoder().encode(source),
      exists: async (candidate) => candidate === "it's.ts"
    })

    expect(compiled).toContain(`import x from "./it's.ts"`)
    expect(compiled).not.toContain(`'./it's.ts'`)
  })
})
