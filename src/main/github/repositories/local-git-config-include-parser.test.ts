import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { parseIncludedConfigPaths } from './local-git-config-include-parser'

it('decodes escaped characters across unquoted and quoted include path fragments', () => {
  const base = resolve('config-root')
  expect(
    parseIncludedConfigPaths('[include]\npath = team\\t"work\\n"config # trailing comment\n', base)
      .paths
  ).toEqual([resolve(base, 'team\twork\nconfig')])
})
