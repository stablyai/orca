import { describe, expect, it } from 'vitest'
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
