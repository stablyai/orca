import { describe, expect, it } from 'vitest'
import { JsoncAwareJSONWorker } from './jsonc-aware-json-worker-class'

const TEXT = '{\n  // comment\n  "a": 1,\n}\n'
const TRAILING_COMMA = 519
const COMMENT_NOT_PERMITTED = 521

async function syntaxDiagnostics(
  uri: string
): Promise<[code: number | string | undefined, severity: number | undefined][]> {
  const worker = new JsoncAwareJSONWorker(
    { getMirrorModels: () => [{ uri: { toString: () => uri }, version: 1, getValue: () => TEXT }] },
    {
      languageId: 'json',
      enableSchemaRequest: false,
      languageSettings: { comments: 'error', trailingCommas: 'error' }
    }
  )
  const diagnostics = await worker.doValidation(uri)
  return diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.severity])
}

describe('JsoncAwareJSONWorker', () => {
  it.each([
    'file:///repo/wrangler.JSONC',
    'vscode-remote://0123456789abcdef/home/me/tsconfig.json',
    'file:///c%3A/repo/jsconfig.base.json',
    'file:///repo/tsconfig-build.json',
    'file:///repo/.vscode/settings.json',
    'file:///repo/.devcontainer/devcontainer.json',
    'file:///repo/.devcontainer.json',
    'file:///repo/.eslintrc.json',
    'file:///repo/.eslintrc',
    'file:///repo/.babelrc',
    'file:///repo/babel.config.json',
    'file:///repo/.jshintrc',
    'file:///repo/typedoc.json'
  ])('ignores comments and warns on trailing commas in %s', async (uri) => {
    expect(await syntaxDiagnostics(uri)).toEqual([[TRAILING_COMMA, 2]])
  })

  it.each([
    'file:///repo/package.json',
    'file:///repo/mytsconfig.json',
    'file:///repo/a.jsonc.json',
    'file:///repo/.claude/settings.json',
    'file:///repo/keybindings.json'
  ])('keeps strict JSON errors in %s', async (uri) => {
    expect(await syntaxDiagnostics(uri)).toEqual([
      [TRAILING_COMMA, 1],
      [COMMENT_NOT_PERMITTED, 1]
    ])
  })
})
