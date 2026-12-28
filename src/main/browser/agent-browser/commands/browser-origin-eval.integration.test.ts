import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import { AgentBrowserBridge } from '../agent-browser-bridge'
import {
  mockBrowserManager,
  mockWebContents,
  overrideBridgeWebContentsLookup
} from '../testing/agent-browser-bridge-test-harness'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { mapDispatcherError } from '../../../runtime/rpc/responses/dispatcher-error-response'
import { getRuntimeMetadataPath } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  BROWSER_EVAL_ORIGIN_METHOD,
  BROWSER_EVAL_ORIGIN_PATH
} from '#shared/browser/automation/browser-eval-origin'

vi.mock('electron', () => ({
  app: { getPath: () => '/app', getAppPath: () => '/project', isPackaged: false },
  webContents: { fromId: () => null }
}))

const exec = promisify(execFile)
const ORIGIN = 'https://example.test:8443'
const URL = `${ORIGIN}/PRIVATE_PAGE_MARKER?query=PRIVATE_QUERY_MARKER`
const NAVIGATION = `${ORIGIN}/PRIVATE_NAVIGATION_MARKER`
const PAGE = 'page-a'
const DOTTED_PAGE = 'page.b'
const PROFILE = 'profile-a'
const OTHER_PROFILE = 'profile-b'
type Scenario =
  | 'eligible'
  | 'absent'
  | 'ambiguous'
  | 'ambiguous-at-dispatch'
  | 'unsupported-page-id'
  | 'profile-replaced'
  | 'navigated'
  | 'exception'
  | 'lost-reply'
  | 'old-runtime'
  | 'invalid-origin'
  | 'remote-selector'
  | 'malformed-command'

async function runOriginEval(
  scenario: Scenario,
  expectOrigin = ORIGIN,
  commandPath: readonly string[] = BROWSER_EVAL_ORIGIN_PATH
) {
  await mkdir('.tmp', { recursive: true })
  const directory = await mkdtemp(join(process.cwd(), '.tmp', 'o'))
  const kind = process.platform === 'win32' ? 'named-pipe' : 'unix'
  const endpoint =
    kind === 'named-pipe' ? `\\\\.\\pipe\\orca-origin-eval-${randomUUID()}` : join(directory, 's')
  const selected = Object.assign(mockWebContents(101, URL, 'PRIVATE_TITLE_MARKER'), { session: {} })
  const otherProfile = Object.assign(mockWebContents(102, URL, 'PRIVATE_PROFILE_TITLE_MARKER'), {
    session: {}
  })
  const otherOrigin = Object.assign(
    mockWebContents(103, 'https://example.test/PRIVATE_UNRELATED_MARKER'),
    { session: {} }
  )
  const tabs = new Map([
    ['page-b', 102],
    ['page-c', 103]
  ])
  if (scenario !== 'absent') {
    tabs.set(scenario === 'unsupported-page-id' ? DOTTED_PAGE : PAGE, 101)
  }
  const contents = new Map([
    [101, selected],
    [102, otherProfile],
    [103, otherOrigin]
  ])
  const profiles = new Map<unknown, string>([
    [selected.session, PROFILE],
    [otherProfile.session, OTHER_PROFILE],
    [otherOrigin.session, PROFILE]
  ])
  const registerDottedMatch = () => {
    tabs.set(DOTTED_PAGE, 104)
    const second = Object.assign(mockWebContents(104, `${ORIGIN}/other`), { session: {} })
    profiles.set(second.session, PROFILE)
    contents.set(104, second)
  }
  if (scenario === 'ambiguous') {
    registerDottedMatch()
  }
  using _profileLookup = vi
    .spyOn(browserSessionRegistry, 'profileIdForSession')
    .mockImplementation((session) => profiles.get(session) ?? null)
  const bridge = new AgentBrowserBridge(mockBrowserManager(tabs))
  overrideBridgeWebContentsLookup(vi.fn((id: number) => contents.get(id)))
  let submissions = 0
  selected.debugger.sendCommand.mockImplementation(async (method) => {
    switch (method) {
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main', loaderId: 'loader-1' } } }
      case 'DOM.getDocument':
        return { root: { nodeType: 9, backendNodeId: 1 } }
      case 'DOM.resolveNode':
        if (scenario === 'profile-replaced') {
          profiles.set(selected.session, OTHER_PROFILE)
        }
        if (scenario === 'ambiguous-at-dispatch') {
          registerDottedMatch()
        }
        return { object: { objectId: 'document-1' } }
      case 'Runtime.callFunctionOn':
        submissions++
        if (scenario === 'navigated') {
          return { result: { value: { actualUrl: NAVIGATION } } }
        }
        if (scenario === 'exception') {
          return { result: {}, exceptionDetails: { text: 'PRIVATE_RENDERER_ERROR_MARKER' } }
        }
        return { result: { value: { value: 'allowed-result' } } }
      case 'Runtime.releaseObject':
        return {}
      default:
        throw new Error(`Unexpected CDP method ${method}`)
    }
  })
  const methods: string[] = []
  const runtimeId = 'synthetic-origin-eval'
  const server = createServer((socket) => {
    const lines = createInterface({ input: socket })
    lines.on('line', async (line) => {
      const { id, method, params } = JSON.parse(line)
      methods.push(method)
      const meta = { runtimeId }
      let response: object
      if (method === 'status.get') {
        response = { id, ok: true, result: {}, _meta: meta }
      } else if (method !== BROWSER_EVAL_ORIGIN_METHOD || scenario === 'old-runtime') {
        response = {
          id,
          ok: false,
          error: { code: 'method_not_found', message: 'PRIVATE_SERVER_ERROR_MARKER' },
          _meta: meta
        }
      } else {
        try {
          const result = await bridge.evaluateAtOrigin(params)
          if (scenario === 'lost-reply') {
            socket.end()
            return
          }
          response = { id, ok: true, result, _meta: meta }
        } catch (error) {
          response = mapDispatcherError({ id, method, authToken: 'synthetic' }, meta, error)
        }
      }
      socket.write(`${JSON.stringify(response)}\n`)
    })
  })
  server.listen(endpoint)
  try {
    await once(server, 'listening')
    await writeFile(
      getRuntimeMetadataPath(directory),
      JSON.stringify({
        runtimeId,
        pid: process.pid,
        authToken: randomUUID(),
        transports: [{ kind, endpoint }]
      }),
      { mode: 0o600 }
    )
    const cli = join(process.cwd(), 'src', 'cli', 'index.ts')
    const origin = scenario === 'invalid-origin' ? URL : expectOrigin
    const result = await exec(
      process.execPath,
      [
        '--import',
        'tsx',
        cli,
        ...commandPath,
        ...(scenario === 'malformed-command' ? ['PRIVATE_COMMAND_MARKER'] : []),
        ...(scenario === 'remote-selector' ? ['--environment', 'PRIVATE_SELECTOR_MARKER'] : []),
        '--expect-origin',
        origin,
        '--expect-profile',
        PROFILE,
        '--expression',
        '"allowed-result"',
        '--json'
      ],
      {
        env: {
          PATH: process.env.PATH,
          ORCA_BACKGROUND_LAUNCH: '1',
          ORCA_USER_DATA_PATH: directory,
          ORCA_PAIRING_CODE: 'PRIVATE_AMBIENT_PAIRING_MARKER'
        },
        timeout: 5_000
      }
    ).then(
      ({ stdout, stderr }) => ({ stdout, stderr, exitCode: 0 }),
      (error) => ({ stdout: error.stdout, stderr: error.stderr, exitCode: error.code })
    )
    expect(result.stderr).toBe('')
    expect(result.stdout).not.toContain('PRIVATE_')
    return { response: JSON.parse(result.stdout), exitCode: result.exitCode, methods, submissions }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
}

describe('origin eval producer output', () => {
  it.each([
    [ORIGIN, BROWSER_EVAL_ORIGIN_PATH],
    [`${ORIGIN}/`, BROWSER_EVAL_ORIGIN_PATH],
    [ORIGIN, ['eval-origin']]
  ] as const)('matches %s via %j on the local runtime', async (origin, commandPath) => {
    const result = await runOriginEval('eligible', origin, commandPath)
    expect(result).toEqual({
      response: {
        ok: true,
        result: { result: 'allowed-result', browserPageId: PAGE, profileId: PROFILE }
      },
      exitCode: 0,
      methods: ['status.get', BROWSER_EVAL_ORIGIN_METHOD],
      submissions: 1
    })
  })

  it.each([
    ['absent', 'browser_eval_page_not_found', false, 0],
    ['ambiguous', 'browser_eval_page_ambiguous', false, 0],
    ['ambiguous-at-dispatch', 'browser_eval_page_ambiguous', false, 0],
    ['unsupported-page-id', 'browser_eval_page_not_found', false, 0],
    ['profile-replaced', 'browser_expected_profile_mismatch', false, 0],
    ['navigated', 'browser_expected_url_mismatch', false, 1],
    ['exception', 'browser_eval_error', true, 1],
    ['lost-reply', 'runtime_unavailable', true, 1],
    ['old-runtime', 'browser_eval_guard_unsupported', false, 0],
    ['invalid-origin', 'invalid_argument', false, 0],
    ['remote-selector', 'browser_eval_guard_unsupported', false, 0],
    ['malformed-command', 'invalid_argument', false, 0]
  ] as const)(
    'keeps %s private on both CLI streams',
    async (scenario, code, mayHaveStarted, submissions) => {
      const result = await runOriginEval(scenario)
      expect(result).toMatchObject({
        response: { ok: false, error: { code, data: { mayHaveStarted } } },
        exitCode: 1,
        submissions
      })
      expect(result.response.error.data).toEqual({ mayHaveStarted })
      expect(result.methods).toEqual(
        ['invalid-origin', 'remote-selector', 'malformed-command'].includes(scenario)
          ? []
          : ['status.get', BROWSER_EVAL_ORIGIN_METHOD]
      )
    }
  )
})
