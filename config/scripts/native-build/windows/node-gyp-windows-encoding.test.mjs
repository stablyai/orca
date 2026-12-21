import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const ROOT = resolve(import.meta.dirname, '../../..', '..')
const tempDirs = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function resolvePython() {
  const configured = [process.env.PYTHON, process.env.npm_config_python]
    .map((value) => value?.trim())
    .filter((value) => Boolean(value))
  const defaults =
    process.platform === 'win32'
      ? [
          ['py', ['-3']],
          ['python', []],
          ['python3', []]
        ]
      : [
          ['python3', []],
          ['python', []]
        ]
  const seen = new Set()
  const candidates = []
  for (const cmd of configured) {
    if (!seen.has(cmd)) {
      seen.add(cmd)
      candidates.push([cmd, []])
    }
  }
  for (const [cmd, prefixArgs] of defaults) {
    const key = [cmd, ...prefixArgs].join('\0')
    if (!seen.has(key)) {
      seen.add(key)
      candidates.push([cmd, prefixArgs])
    }
  }
  for (const [cmd, prefixArgs] of candidates) {
    const probe = spawnSync(
      cmd,
      [...prefixArgs, '-c', 'import sys; raise SystemExit(0 if sys.version_info[0] >= 3 else 1)'],
      { encoding: 'utf8' }
    )
    if (!probe.error && probe.status === 0) {
      return { cmd, prefixArgs }
    }
  }
  const tried = candidates.map(([cmd, prefixArgs]) => [cmd, ...prefixArgs].join(' '))
  throw new Error(`Python 3 is required to verify node-gyp scripts; tried ${tried.join(', ')}`)
}

function resolveNodeGypPylibDirs() {
  const rootNodeGyp = dirname(realpathSync(require.resolve('node-gyp/package.json')))
  const rebuildDir = realpathSync(join(ROOT, 'node_modules', '@electron', 'rebuild'))
  const rebuildNodeGyp = dirname(
    realpathSync(require.resolve('node-gyp/package.json', { paths: [rebuildDir] }))
  )
  return [...new Set([rootNodeGyp, rebuildNodeGyp])].map((dir) => join(dir, 'gyp', 'pylib'))
}

const VERIFY_SCRIPT = [
  'import os, sys',
  'sys.path.insert(0, sys.argv[1])',
  'import gyp.easy_xml as easy_xml',
  'import gyp.MSVSNew as msvs_new',
  'import gyp.MSVSVersion as msvs_version',
  'out_dir = sys.argv[2]',
  'non_ascii = "\\ud64d\\uae38\\ub3d9"',
  'xml_path = os.path.join(out_dir, "test.vcxproj.filters")',
  // Second write reads the existing UTF-8 file back; fails with UnicodeDecodeError on CP949 or TypeError on UTF-8 locales if unpatched.
  'easy_xml.WriteXmlIfChanged(["Project", {}, non_ascii], xml_path)',
  'os.utime(xml_path, (1700000000, 1700000000))',
  'before_mtime = os.stat(xml_path).st_mtime_ns',
  'easy_xml.WriteXmlIfChanged(["Project", {}, non_ascii], xml_path)',
  'after_mtime = os.stat(xml_path).st_mtime_ns',
  'if after_mtime != before_mtime: raise RuntimeError(f"identical XML rewritten: {before_mtime} != {after_mtime}")',
  'sln_path = os.path.join(out_dir, "binding.sln")',
  'version = msvs_version.VisualStudioVersion("2022", "Visual Studio 2022", solution_version="12.00", project_version="17.0", flat_sln=False, uses_vcxproj=True, path="C:\\\\VS", sdk_based=False)',
  'folder = msvs_new.MSVSFolder(os.path.join(out_dir, non_ascii), name=f"({non_ascii})")',
  'msvs_new.MSVSSolution(sln_path, version=version, entries=[folder], variants=["Release|x64"]).Write()'
].join('\n')

it('writes UTF-8 BOM solution files and compares XML as bytes across both installed node-gyp copies', () => {
  const python = resolvePython()
  const pylibDirs = resolveNodeGypPylibDirs()
  expect(pylibDirs.length).toBeGreaterThanOrEqual(2)

  for (const pylibDir of pylibDirs) {
    const outDir = mkdtempSync(join(tmpdir(), 'node-gyp-encoding-'))
    tempDirs.push(outDir)

    const result = spawnSync(
      python.cmd,
      [...python.prefixArgs, '-X', 'utf8=0', '-c', VERIFY_SCRIPT, pylibDir, outDir],
      { encoding: 'utf8' }
    )
    expect(result.status, `${pylibDir}: ${result.stderr || result.stdout}`).toBe(0)

    const xml = readFileSync(join(outDir, 'test.vcxproj.filters'), 'utf8')
    expect(xml).toContain('\ud64d\uae38\ub3d9')

    const slnBytes = readFileSync(join(outDir, 'binding.sln'))
    expect(slnBytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
    const slnText = slnBytes.subarray(3).toString('utf8')
    expect(
      slnText.startsWith('Microsoft Visual Studio Solution File, Format Version 12.00\r\n')
    ).toBe(true)
    expect(slnText).toContain('(\ud64d\uae38\ub3d9)')
  }
})
