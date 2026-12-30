const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')
const { assertHeldUnchanged, replaceTogether } = require('../model-bundles.mjs')

const project = path.join(__dirname, '../..')

function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-model-bundles-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

// Whether this account is refused a write to the directory now that it takes none from anyone.
function lockDirectory(directory) {
  fs.chmodSync(directory, 0o500)
  const probe = path.join(directory, 'probe')
  try {
    fs.writeFileSync(probe, 'x')
  } catch {
    return true
  }
  fs.rmSync(probe, { force: true })
  fs.chmodSync(directory, 0o700)
  return false
}

test('each native model evaluates where only module and exports are defined, as on ArkTS', () => {
  // ArkTS has no Web TextEncoder or URL. A model may use only what it defines itself, through the runtime
  // shim, or what the page installs; Node, which has both, would not show a model that reaches for either.
  const manifest = JSON.parse(
    fs.readFileSync(path.join(project, 'tools/vendor/manifest.json'), 'utf8')
  )
  const bundles = Object.keys(manifest.sha256).filter((file) =>
    file.startsWith('entry/src/main/ets/vendor/')
  )
  assert.ok(bundles.length > 0)
  for (const file of bundles) {
    const sandbox = { module: { exports: {} } }
    sandbox.exports = sandbox.module.exports
    vm.runInNewContext(fs.readFileSync(path.join(project, file), 'utf8'), sandbox)
  }
})

test('a bundled input is held by the revision, and the checkout holds the revision of it', (t) => {
  const root = scratch(t)
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  const identity = [
    '-c',
    'user.name=orca',
    '-c',
    'user.email=orca@example.invalid',
    '-c',
    'commit.gpgsign=false'
  ]
  git('init', '-q')
  git(...identity, 'commit', '-q', '--allow-empty', '-m', 'root')
  fs.mkdirSync(path.join(root, 'mobile/src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'mobile/src/tracked.ts'), 'export const a = 1\n')
  git('add', 'mobile/src/tracked.ts')
  git(...identity, 'commit', '-q', '-m', 'tracked')
  const revision = git('rev-parse', 'HEAD').trim()
  assertHeldUnchanged(root, revision, ['mobile/src/tracked.ts'])

  // An untracked file differs from nothing, so a diff against a commit that lacks it is quiet.
  fs.writeFileSync(path.join(root, 'mobile/src/untracked.ts'), 'export const b = 2\n')
  assert.throws(
    () => assertHeldUnchanged(root, revision, ['mobile/src/tracked.ts', 'mobile/src/untracked.ts']),
    /untracked\.ts/
  )
  fs.writeFileSync(path.join(root, 'mobile/src/tracked.ts'), 'export const a = 2\n')
  assert.throws(
    () => assertHeldUnchanged(root, revision, ['mobile/src/tracked.ts']),
    /Changed since/
  )
  // An index entry told to expect no change hides it from a diff. The file on disk is what is read.
  for (const flag of ['--assume-unchanged', '--skip-worktree']) {
    git('update-index', flag, 'mobile/src/tracked.ts')
    assert.throws(
      () => assertHeldUnchanged(root, revision, ['mobile/src/tracked.ts']),
      /Changed since[\s\S]*tracked\.ts/
    )
    git('update-index', '--no-assume-unchanged', '--no-skip-worktree', 'mobile/src/tracked.ts')
  }
})

test('the bundles and their manifest are replaced together or not at all', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-model-bundles-'))
  const bundle = path.join(root, 'vendor', 'model.js')
  const locked = path.join(root, 'locked')
  const manifest = path.join(locked, 'manifest.json')
  for (const file of [bundle, manifest]) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `old ${path.basename(file)}`)
  }
  try {
    // The manifest is the one the vendor check reads the bundles by.
    if (!lockDirectory(locked)) {
      t.skip('this account is not refused a write to a directory that takes none')
      return
    }
    assert.throws(() =>
      replaceTogether(root, [
        { target: bundle, contents: 'new bundle' },
        { target: manifest, contents: 'new manifest' }
      ])
    )
    assert.equal(fs.readFileSync(bundle, 'utf8'), 'old model.js')
    assert.equal(fs.readFileSync(manifest, 'utf8'), 'old manifest.json')
    assert.deepEqual(fs.readdirSync(root).sort(), ['locked', 'vendor'])
  } finally {
    fs.chmodSync(locked, 0o700)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a completed publication leaves nothing staged behind', (t) => {
  const root = scratch(t)
  const kept = path.join(root, 'vendor', 'model.js')
  const added = path.join(root, 'vendor', 'added.js')
  fs.mkdirSync(path.dirname(kept), { recursive: true })
  fs.writeFileSync(kept, 'old')
  replaceTogether(root, [
    { target: kept, contents: 'new' },
    { target: added, contents: 'added' }
  ])
  assert.equal(fs.readFileSync(kept, 'utf8'), 'new')
  assert.equal(fs.readFileSync(added, 'utf8'), 'added')
  assert.deepEqual(fs.readdirSync(root), ['vendor'])
})

test('nothing is replaced when the new contents cannot be staged', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-model-bundles-'))
  const bundle = path.join(root, 'vendor', 'model.js')
  fs.mkdirSync(path.dirname(bundle), { recursive: true })
  fs.writeFileSync(bundle, 'old')
  try {
    if (!lockDirectory(root)) {
      t.skip('this account is not refused a write to a directory that takes none')
      return
    }
    assert.throws(() => replaceTogether(root, [{ target: bundle, contents: 'new' }]))
    assert.equal(fs.readFileSync(bundle, 'utf8'), 'old')
  } finally {
    fs.chmodSync(root, 0o700)
    fs.rmSync(root, { recursive: true, force: true })
  }
})
