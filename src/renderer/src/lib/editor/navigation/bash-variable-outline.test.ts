import { describe, expect, it } from 'vitest'
import { resolveSymbolDefinitions, type DefinitionSearchHost } from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

const ISSUE_SCRIPT = [
  'CONFIG_DIR=/etc/app',
  'export LOG_LEVEL=info',
  'readonly MAX_RETRIES=3',
  '',
  'deploy() {',
  '  echo "$CONFIG_DIR"',
  '}',
  ''
].join('\n')

const host: DefinitionSearchHost = {
  searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
  pathsExist: async (paths) => paths.map(() => false),
  readFile: async () => null,
  readSourceFile: async (path) =>
    path === '/repo/env.sh' ? { content: 'export CONFIG_DIR=/srv/app\n' } : null
}

function usage(sourceText: string, symbolName = 'CONFIG_DIR') {
  const lines = sourceText.split('\n')
  const index = lines.findLastIndex((line) => line.includes(symbolName))
  const lineText = lines[index]!
  return {
    worktreePath: '/repo',
    filePath: '/repo/start.sh',
    relativePath: 'start.sh',
    languageId: 'shell',
    sourceText,
    lineText,
    lineNumber: index + 1,
    column: lineText.lastIndexOf(symbolName) + 1,
    symbolName
  }
}

it('allows single-letter hover only for Bash expansions', async () => {
  const local = usage('X=1\necho "$X"', 'X')
  expect(await resolveSymbolHoverPreview(local, host, () => 'shell')).toMatchObject({
    signature: 'X=1'
  })
  const sourced = usage('source ./env.sh\necho "${X}"', 'X')
  expect(
    await resolveSymbolHoverPreview(
      sourced,
      {
        ...host,
        readSourceFile: async () => ({ content: 'X=2' })
      },
      () => 'shell'
    )
  ).toMatchObject({ signature: 'X=2', locationLabel: 'env.sh:1' })
  const command = usage('X() { :; }\nX', 'X')
  expect(await resolveSymbolHoverPreview(command, host, () => 'shell')).toBeNull()
})

it('resolves Bash expansions against the script and a directly sourced file', async () => {
  const request = usage(ISSUE_SCRIPT)
  expect(await resolveSymbolDefinitions(request, host)).toMatchObject([
    { relativePath: 'start.sh', line: 1, column: 1 }
  ])
  expect(await resolveSymbolHoverPreview(request, host, () => 'shell')).toMatchObject({
    signature: 'CONFIG_DIR=/etc/app'
  })
  const sourced = usage('source "./env.sh"\nexport CONFIG_DIR\necho "${CONFIG_DIR}"')
  expect(await resolveSymbolDefinitions(sourced, host)).toMatchObject([
    { relativePath: 'env.sh', line: 1, column: 8 }
  ])
})

it.each([
  'readonly CONFIG_DIR\necho "$CONFIG_DIR"',
  'helper() { read -r CONFIG_DIR; for CONFIG_DIR in *; do :; done; source ./env.sh; }\necho "$CONFIG_DIR"',
  'read -p CONFIG_DIR OTHER\necho "$CONFIG_DIR"',
  'mapfile -C CONFIG_DIR OTHER\necho "$CONFIG_DIR"',
  'echo $((CONFIG_DIR)) $((CONFIG_DIR == 1)) $((OTHER = CONFIG_DIR + 1))\necho "$CONFIG_DIR"',
  'CONFIG_DIR="$CONFIG_DIR/more"'
])('finds the previous binding through %s', async (statement) => {
  const request = usage(`CONFIG_DIR=/etc\n${statement}`)
  expect(await resolveSymbolDefinitions(request, host)).toMatchObject([
    { relativePath: 'start.sh', line: 1, column: 1 }
  ])
})

it.each([
  'read -p "$CONFIG_DIR" CONFIG_DIR',
  'readarray -C "$CONFIG_DIR" CONFIG_DIR',
  'mapfile -C "$CONFIG_DIR" CONFIG_DIR',
  'source ./env.sh "$CONFIG_DIR"'
])('expands arguments before running %s', async (statement) => {
  const request = usage(`CONFIG_DIR=/etc\n${statement}`)
  request.column = statement.indexOf('CONFIG_DIR') + 1
  expect(await resolveSymbolDefinitions(request, host)).toMatchObject([
    { relativePath: 'start.sh', line: 1 }
  ])
})

it('resolves cross-file functions without a source preview provider', async () => {
  const request = usage('CONFIG_DIR')
  const targets = await resolveSymbolDefinitions(request, {
    ...host,
    readSourceFile: undefined,
    readFile: async () => ({ content: 'CONFIG_DIR() { :; }' }),
    searchFiles: async () => ({
      files: [{ filePath: '/repo/lib.sh', relativePath: 'lib.sh', matches: [] }],
      totalMatches: 1,
      truncated: false
    })
  })
  expect(targets).toMatchObject([{ relativePath: 'lib.sh', line: 1 }])
})

it('never uses ordinary file access for source-directed navigation', async () => {
  const request = usage('source ./env.sh\necho "$CONFIG_DIR"')
  const ordinary = { ...host, readFile: async () => ({ content: 'CONFIG_DIR=/outside' }) }
  expect(await resolveSymbolHoverPreview(request, ordinary, () => 'shell')).toMatchObject({
    signature: 'export CONFIG_DIR=/srv/app'
  })
  expect(
    await resolveSymbolDefinitions(request, { ...ordinary, readSourceFile: undefined })
  ).toEqual([])
  expect(
    await resolveSymbolHoverPreview(
      request,
      {
        ...ordinary,
        readSourceFile: async () => null
      },
      () => 'shell'
    )
  ).toBeNull()
})

it('prefers the sourced binding and only falls back after a successful scan without a write', async () => {
  const request = usage('CONFIG_DIR=/etc\n. ./env.sh\necho "$CONFIG_DIR"')
  expect(await resolveSymbolDefinitions(request, host)).toMatchObject([{ relativePath: 'env.sh' }])
  expect(await resolveSymbolHoverPreview(request, host, () => 'shell')).toMatchObject({
    signature: 'export CONFIG_DIR=/srv/app'
  })
  for (const content of ['unset CONFIG_DIR', 'read CONFIG_DIR', 'if']) {
    expect(
      await resolveSymbolDefinitions(request, {
        ...host,
        readSourceFile: async () => ({ content })
      })
    ).toEqual([])
  }
  expect(
    await resolveSymbolDefinitions(request, { ...host, readSourceFile: async () => null })
  ).toEqual([])
  expect(
    await resolveSymbolDefinitions(request, {
      ...host,
      readSourceFile: async () => ({ content: 'OTHER=1' })
    })
  ).toMatchObject([{ relativePath: 'start.sh', line: 1 }])
})

it.each([
  'local CONFIG_DIR',
  'read -r "CONFIG_DIR"',
  'read -p prompt CONFIG_DIR',
  'readarray -C callback CONFIG_DIR',
  'mapfile -C callback CONFIG_DIR',
  'read -a CONFIG_DIR',
  'read -rp prompt -- CONFIG_DIR',
  '((CONFIG_DIR++))',
  'echo $((CONFIG_DIR++))',
  'echo $((++CONFIG_DIR))',
  'echo $((CONFIG_DIR += 1))',
  'echo "${CONFIG_DIR:=x}"',
  'for CONFIG_DIR in *; do :; done'
])('does not jump past %s to a global assignment or a same-named function', async (write) => {
  const shadowed = usage(
    `CONFIG_DIR=/etc\nCONFIG_DIR() { :; }\nf() { ${write}; echo "$CONFIG_DIR"; }`
  )
  expect(await resolveSymbolDefinitions(shadowed, host)).toEqual([])
})

describe('Bash top-level variables in Go to Symbol', () => {
  it('lists top-level assignments but not function locals or command prefixes', async () => {
    const symbols = await findAllDefinitionsInText('bash', ISSUE_SCRIPT)
    expect(symbols.map((s) => `${s.name}:${s.kind}:${s.outlineOnly}`)).toEqual([
      'CONFIG_DIR:variable:true',
      'LOG_LEVEL:variable:true',
      'MAX_RETRIES:constant:true',
      'deploy:function:false'
    ])
    expect(await findDefinitionsInText('bash', ISSUE_SCRIPT, 'CONFIG_DIR')).toEqual([])

    const mixedScript = [
      'declare -rx TTL=5',
      'LANG=C sort file',
      'deploy() {',
      '  local tmp=1',
      '  COUNT=2',
      '}',
      'for f in *; do LAST=$f; done',
      ''
    ].join('\n')
    expect(
      (await findAllDefinitionsInText('bash', mixedScript)).map((s) => `${s.name}:${s.kind}`)
    ).toEqual(['TTL:constant', 'deploy:function'])
  })

  it('never lets top-level assignments displace functions from the outline', async () => {
    const assignments = Array.from({ length: 600 }, (_, index) => `VAR_${index}=${index}`)
    const script = [...assignments, 'deploy() { :; }', ''].join('\n')
    const symbols = await findAllDefinitionsInText('bash', script)
    expect(symbols.find((s) => s.name === 'deploy')?.kind).toBe('function')
    expect(symbols[0]).toMatchObject({ name: 'VAR_0', kind: 'variable' })
  })
})
