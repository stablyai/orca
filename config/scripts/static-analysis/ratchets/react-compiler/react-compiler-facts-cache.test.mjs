import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scanRenderer } from './check-react-compiler-compat-ratchet.mjs'
import { analysisFiles } from '../../clone-result-cache/analysis-signature.mjs'
import { FACTS_MODULE } from './react-compiler-facts-cache.mjs'

const SAFE_HOOK = 'export function useRows(count) {\n  return { getTotalSize: () => count }\n}\n'
const VIRTUALIZER_HOOK =
  "import { useVirtualizer } from '@tanstack/react-virtual'\n" +
  'export function useRows(count) {\n  return useVirtualizer({ count })\n}\n'
const SAFE_READER = 'export function scopeKey(id) {\n  return id\n}\n'
const LIVE_READER = 'export function scopeKey(id) {\n  return getProviderRuntimeContextKey(id)\n}\n'
const CONSUMER = `import { useRows } from './use-rows'
import { scopeKey } from './scope-key'
export function List({ count, id }: { count: number; id: string }) {
  const rows = useRows(count)
  const key = scopeKey(id)
  return <div data-key={key}><i>{rows.getTotalSize()}</i></div>
}
`

let root

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'react-compiler-facts-'))
  vi.stubEnv('CI', '')
  vi.stubEnv('ORCA_REACT_COMPILER_RATCHET_CACHE', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

function write(name, text) {
  writeFileSync(path.join(root, 'src/renderer/src', name), text)
}

async function hazardKeys() {
  return [...(await scanRenderer(root)).hazards.keys()].sort()
}

it('finds a hazard an edited helper creates in an unchanged cached file, even from a corrupt cache', async () => {
  mkdirSync(path.join(root, 'src/renderer/src'), { recursive: true })
  write('use-rows.ts', SAFE_HOOK)
  write('scope-key.ts', SAFE_READER)
  write('list.tsx', CONSUMER)
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '.'], { cwd: root })
  expect(await hazardKeys()).toEqual([])

  write('use-rows.ts', VIRTUALIZER_HOOK)
  write('scope-key.ts', LIVE_READER)
  const expected = [
    'src/renderer/src/list.tsx#List:live-read-in-memo-block',
    'src/renderer/src/list.tsx#List:virtualizer-in-memo-block'
  ]
  expect(await hazardKeys()).toEqual(expected)

  const directory = path.join(root, '.git/orca-cache/react-compiler-ratchet-v1-shards')
  const file = readdirSync(directory)
    .map((name) => path.join(directory, name))
    .find((part) => readFileSync(part, 'utf8').includes('List:virtualizer-in-memo-block'))
  const intact = readFileSync(file, 'utf8')
  for (const damaged of ['', intact.slice(0, -20), intact.replaceAll('List:', 'Lost:')]) {
    writeFileSync(file, damaged)
    expect(await hazardKeys()).toEqual(expected)
  }

  write('use-rows.ts', SAFE_HOOK)
  write('scope-key.ts', SAFE_READER)
  expect(await hazardKeys()).toEqual([])
})

it('keys the cache on every local module the analysis runs', () => {
  expect(analysisFiles(FACTS_MODULE).map((file) => path.basename(file))).toEqual([
    'react-compiler-file-facts.mjs',
    'react-compiler-hazards.mjs',
    'typescript-api.mjs'
  ])
})
