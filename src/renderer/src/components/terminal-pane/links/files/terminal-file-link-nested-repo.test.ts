// Real git: a diff header names its path from the root of the repository git ran in.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, normalize } from 'node:path'
import { Terminal } from '@xterm/headless'
import type { ILink, ILinkProvider } from '@xterm/xterm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const { openDetectedFilePath } = vi.hoisted(() => ({ openDetectedFilePath: vi.fn() }))
vi.mock('./terminal-file-open-routing', () => ({ openDetectedFilePath }))

import { useAppStore } from '@/store'
import { removeTree } from '../../../../../../shared/file-write/windows-transient-lock-removal'
import { composeWorktreeId } from '../../../../../../shared/worktree/id'
import { openFilePathLinkAtBufferPosition } from './terminal-file-link-hit-testing'
import { repoRootFileLinkHost } from './terminal-file-link-repo-root'
import { createFilePathLinkProvider, type LinkHandlerDeps } from './terminal-link-handlers'
import {
  startTerminalPathExistsProbe,
  writeTerminalPathExistence,
  type TerminalPathExistsCache
} from './terminal-path-exists-cache'

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-diff-header-')))
const app = join(scratch, 'app')
const worktreeId = composeWorktreeId('repo', app)
const initialState = useAppStore.getState()
const pathsExist = vi.fn(async (paths: string[]) => paths.map((path) => existsSync(path)))
const cmdClick = { metaKey: true, ctrlKey: true, button: 0, preventDefault: () => {} }

// Why: keep the developer's global/system config (hooks, signing) out of these repositories.
const {
  GIT_DIR: _gitDir,
  GIT_WORK_TREE: _workTree,
  GIT_INDEX_FILE: _indexFile,
  GIT_COMMON_DIR: _commonDir,
  ...inheritedEnv
} = process.env
const gitEnv = {
  ...inheritedEnv,
  GIT_CONFIG_GLOBAL: join(scratch, 'empty-gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1'
}

function git(args: string[], cwd: string): string {
  return execFileSync(
    'git',
    [
      '-c',
      'protocol.file.allow=always',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid'
    ].concat(args),
    { cwd, env: gitEnv, stdio: 'pipe', encoding: 'utf8' }
  )
}

function write(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

function initRepo(dir: string): void {
  write(join(dir, 'README.md'), '# seed\n')
  write(join(dir, 'src', 'app.ts'), 'export {}\n')
  git(['init', '-q'], dir)
  git(['add', '.'], dir)
  git(['commit', '-qm', 'seed'], dir)
}

beforeAll(() => {
  writeFileSync(join(scratch, 'empty-gitconfig'), '')
  initRepo(join(scratch, 'lib'))
  initRepo(app)
  git(['submodule', 'add', '-q', join(scratch, 'lib'), 'vendor/lib'], app)
  git(['commit', '-qm', 'add lib'], app)
  // A clone keeps a `.git` folder; the submodule and the worktree keep a `.git` file.
  git(['clone', '-q', join(scratch, 'lib'), 'vendor/other'], app)
  git(['worktree', 'add', '-q', '-b', 'feature', '.worktrees/feature'], app)
  // Each file below also exists in the workspace repository, where it is unchanged.
  write(join(app, 'src', 'app.ts'), 'export const app = 1\n')
  write(join(app, 'vendor', 'lib', 'README.md'), '# lib\n')
  write(join(app, 'vendor', 'other', 'src', 'app.ts'), 'export const other = 1\n')
  write(join(app, '.worktrees', 'feature', 'src', 'app.ts'), 'export const feature = 1\n')
  // A local repository, so the panes' existence checks run on this machine.
  useAppStore.setState({
    repos: [{ id: 'repo', path: app, displayName: 'app', badgeColor: '#6366f1', addedAt: 0 }]
  })
  vi.stubGlobal('window', {
    api: { shell: { pathsExist } }
  })
}, 60_000)

async function hoverablePane(cwd: string, rows: string[]) {
  const terminal = new Terminal({ cols: 200, rows: 5, allowProposedApi: true })
  await new Promise<void>((resolve) => terminal.write(rows.join('\r\n'), resolve))
  const pane = { id: 1, terminal, linkTooltip: { style: {} } }
  const deps = {
    worktreeId,
    worktreePath: app,
    startupCwd: cwd,
    managerRef: { current: { getPanes: () => [pane] } },
    linkProviderDisposablesRef: { current: new Map() },
    pathExistsCache: new Map() satisfies TerminalPathExistsCache,
    runtimeEnvironmentId: null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the provider reads only the pane's buffer and the fields above.
  const provider = createFilePathLinkProvider(pane.id, deps as unknown as LinkHandlerDeps, '')
  return { terminal, deps, provider }
}

const hover = (provider: ILinkProvider, row: number) =>
  new Promise<ILink[] | undefined>((resolve) => provider.provideLinks(row, resolve))

function agePathAnswers(cache: TerminalPathExistsCache): void {
  const aged = startTerminalPathExistsProbe(0)
  for (const [key, entry] of Array.from(cache)) {
    writeTerminalPathExistence(cache, key, entry.exists, aged)
  }
}

async function openHoveredLinks(
  provider: ILinkProvider,
  row: number,
  terminal: Terminal,
  deps: Awaited<ReturnType<typeof hoverablePane>>['deps']
): Promise<void> {
  for (const link of (await hover(provider, row)) ?? []) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: activation reads only these MouseEvent fields.
    link.activate(cmdClick as unknown as MouseEvent, link.text)
    // The click fallback reads what the hover above asked the host.
    openFilePathLinkAtBufferPosition(terminal.buffer.active, link.range.start, terminal.cols, deps)
  }
}

const openedPaths = () => openDetectedFilePath.mock.calls.map(([path]) => normalize(String(path)))

beforeEach(() => {
  openDetectedFilePath.mockClear()
  pathsExist.mockClear()
})

afterAll(async () => {
  vi.unstubAllGlobals()
  useAppStore.setState(initialState)
  await removeTree(scratch)
})

it.each([
  ['the workspace root (control)', '.', 'src/app.ts', 'src/app.ts'],
  ['a folder of the workspace repository (control)', 'src', 'app.ts', 'src/app.ts'],
  ['a submodule', 'vendor/lib', 'README.md', 'vendor/lib/README.md'],
  ['a nested clone', 'vendor/other', 'src/app.ts', 'vendor/other/src/app.ts'],
  [
    'a linked worktree inside the checkout',
    '.worktrees/feature',
    'src/app.ts',
    '.worktrees/feature/src/app.ts'
  ]
])('opens the file git diffed from a terminal in %s', async (_where, cwdPath, pathspec, file) => {
  const cwd = join(app, cwdPath)
  const headers = git(['diff', '--', pathspec], cwd)
    .split('\n')
    .filter((line) => /^(?:diff --git |--- |\+\+\+ )/.test(line))
  expect(headers).toHaveLength(3)
  const { terminal, deps, provider } = await hoverablePane(cwd, headers)
  for (const row of [1, 2, 3]) {
    await openHoveredLinks(provider, row, terminal, deps)
  }
  // `diff --git` names the file twice, `---` and `+++` once each; each is hovered, then clicked.
  expect(openedPaths()).toEqual(Array(8).fill(join(app, file)))
})

it.each([
  ['the workspace root', 1, '.', 'src/app.ts'],
  ['a plain subfolder', 1, 'src', 'src/app.ts'],
  ['a submodule', 2, 'vendor/lib', 'README.md']
])(
  'first diff header hover from %s sends %i host request(s)',
  async (_where, requests, cwdPath, path) => {
    const { provider } = await hoverablePane(join(app, cwdPath), [`+++ b/${path}`])
    expect(await hover(provider, 1)).toHaveLength(1)
    expect(pathsExist).toHaveBeenCalledTimes(requests)
    // Answers are cached, so hovering again asks nothing.
    expect(await hover(provider, 1)).toHaveLength(1)
    expect(pathsExist).toHaveBeenCalledTimes(requests)
  }
)

it('asks an aged missing .git again only alongside a header re-check', async () => {
  const rows = ['+++ b/src/app.ts', '+++ b/src/missing.ts']
  const { provider, deps } = await hoverablePane(join(app, 'src'), rows)
  await hover(provider, 1)
  await hover(provider, 2)
  agePathAnswers(deps.pathExistsCache)
  const marker = join(app, 'src', '.git')
  pathsExist.mockClear()
  // The header was found from the workspace root, so its re-hover leaves the `.git` answer as is.
  expect(await hover(provider, 1)).toHaveLength(1)
  expect(pathsExist.mock.calls.flatMap(([paths]) => paths)).not.toContain(marker)
  pathsExist.mockClear()
  await hover(provider, 2)
  expect(pathsExist.mock.calls).toHaveLength(1)
  expect(pathsExist.mock.calls[0][0]).toEqual(
    expect.arrayContaining([marker, join(app, 'src', 'missing.ts')])
  )
})

it('click reuses an expired .git marker until hover re-probes it as removed', async () => {
  const nested = join(app, 'src')
  const marker = join(nested, '.git')
  const { terminal, deps, provider } = await hoverablePane(nested, ['+++ b/src/app.ts'])
  mkdirSync(marker)
  try {
    await hover(provider, 1)
  } finally {
    rmSync(marker, { recursive: true, force: true })
  }
  agePathAnswers(deps.pathExistsCache)
  pathsExist.mockClear()
  const host = { cwd: nested, worktreeId, worktreePath: app }
  expect(repoRootFileLinkHost(host, deps.pathExistsCache)?.cwd).toBe(nested)
  await openHoveredLinks(provider, 1, terminal, deps)
  expect(pathsExist.mock.calls).toEqual([[expect.arrayContaining([marker])]])
  expect(repoRootFileLinkHost(host, deps.pathExistsCache)?.cwd).toBe(app)
  expect(openedPaths()).toEqual(Array(2).fill(join(app, 'src', 'app.ts')))
})
