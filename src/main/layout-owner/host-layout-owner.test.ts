import { readFileSync } from 'node:fs'
import path from 'node:path'
import { buildSync } from 'esbuild'
import { describe, expect, it } from 'vitest'
import {
  createLayoutOwnerBanner,
  resolvesLayoutOwnerBeforeModules
} from '../../../config/build-plugins/layout-owner-banner'
import { createMainEntryPostBanner } from '../../../config/build-plugins/main-entry-post-banner'
import { MAIN_BUILD_ENTRY_POINTS } from '../../../config/build-plugins/main-build-entry-points'
import { resolveHostLayoutOwner, settleServerLayoutOwnerEnv } from './host-layout-owner'

type Env = Record<string, string | undefined>

function runBanner(input: {
  argv: string[]
  env: Env
  flag?: string
  buildEnabled?: boolean
}): Env {
  const env = { ...input.env }
  const fakeRequire = (id: string): unknown => {
    if (id === 'node:path') {
      return path
    }
    if (id === 'electron') {
      return { app: { isPackaged: true, getPath: () => '/user-data', getName: () => 'Orca' } }
    }
    if (id === 'node:fs') {
      return {
        readFileSync: () => {
          if (input.flag === undefined) {
            throw new Error('ENOENT')
          }
          return input.flag
        }
      }
    }
    throw new Error(`unexpected require ${id}`)
  }
  const fakeProcess = { env, argv: input.argv, platform: 'darwin' }
  new Function(
    'require',
    'process',
    'globalThis',
    'console',
    createLayoutOwnerBanner(input.buildEnabled ?? true)
  )(fakeRequire, fakeProcess, {}, { warn: () => {} })
  return env
}

describe('host layout owner', () => {
  it('resolves in the Electron banner exactly as orcad and the desktop resolver do', () => {
    const envs: Env[] = [
      {},
      { ORCA_LAYOUT_OWNER: 'main' },
      { ORCA_LAYOUT_OWNER: 'window' },
      { ORCA_LAYOUT_OWNER: 'bogus' },
      { ORCA_SERVER_LAYOUT_OWNER: 'main' },
      { ORCA_LAYOUT_OWNER: '', ORCA_SERVER_LAYOUT_OWNER: '' },
      { ORCA_LAYOUT_OWNER: 'main', ORCA_SERVER_LAYOUT_OWNER: 'window' },
      // A parent's resolved value is never this host's.
      { ORCA_LAYOUT_OWNER_RESOLVED: 'main' },
      { ORCA_LAYOUT_OWNER_RESOLVED: 'window' }
    ]
    for (const [buildEnabled, server] of [false, true].flatMap((b) => [
      [b, false],
      [b, true]
    ])) {
      for (const flag of [undefined, 'main\n', 'window', 'junk']) {
        for (const env of envs) {
          const expected = resolveHostLayoutOwner({
            server,
            env,
            readFlag: () => flag,
            buildEnabled
          }).owner
          // A shipped build never takes the new path, whatever its setting says.
          if (!buildEnabled) {
            expect(expected).toBe('window')
          }
          // Electron's own flag, and the CLI form preflight normalizes later (serve-mode-argv.ts).
          const argvs = server
            ? [
                ['orca', '--serve'],
                ['Orca', 'serve', '--json']
              ]
            : [['orca']]
          for (const argv of argvs) {
            const settled = runBanner({ argv, env, flag, buildEnabled })
            if (buildEnabled) {
              expect(
                settled.ORCA_LAYOUT_OWNER_RESOLVED,
                JSON.stringify({ argv, flag, env, buildEnabled })
              ).toBe(expected)
            } else {
              // Shipped switch-off builds emit no banner and leave process.env untouched.
              expect(settled, JSON.stringify({ argv, flag, env, buildEnabled })).toEqual(env)
            }
          }
          if (server) {
            const orcadEnv = { ...env }
            settleServerLayoutOwnerEnv(orcadEnv, buildEnabled)
            if (buildEnabled) {
              expect(orcadEnv.ORCA_LAYOUT_OWNER_RESOLVED).toBe(expected)
              expect(orcadEnv.ORCA_LAYOUT_OWNER).toBeUndefined()
            } else {
              expect(orcadEnv).toEqual(env)
            }
          }
        }
      }
    }
    // Both desktop and servers default to main when unset.
    expect(runBanner({ argv: ['orca'], env: {} }).ORCA_LAYOUT_OWNER_RESOLVED).toBe('main')
    expect(runBanner({ argv: ['orca', '--serve'], env: {} }).ORCA_LAYOUT_OWNER_RESOLVED).toBe(
      'main'
    )
    // A desktop that overrode its layout owner never flips the server it starts.
    expect(
      runBanner({
        argv: ['orca', '--serve'],
        env: { ORCA_LAYOUT_OWNER: 'window', ORCA_LAYOUT_OWNER_RESOLVED: 'window' },
        flag: 'window'
      }).ORCA_LAYOUT_OWNER_RESOLVED
    ).toBe('main')
  })

  it('resolves before index.js loads any chunk in switch-on builds and omits the banner in switch-off builds', () => {
    const previous = process.env.ORCA_LAYOUT_OWNER
    try {
      process.env.ORCA_LAYOUT_OWNER = 'main'
      const switchOnBanner = createMainEntryPostBanner(
        { fileName: 'index.js', moduleIds: [MAIN_BUILD_ENTRY_POINTS.index] },
        () => ''
      )
      expect(
        resolvesLayoutOwnerBeforeModules(`${switchOnBanner}require("./chunks/shared.js")`)
      ).toBe(true)
      expect(
        resolvesLayoutOwnerBeforeModules(`require("./chunks/shared.js")\n${switchOnBanner}`)
      ).toBe(false)

      delete process.env.ORCA_LAYOUT_OWNER
      const defaultOnBanner = createMainEntryPostBanner(
        { fileName: 'index.js', moduleIds: [MAIN_BUILD_ENTRY_POINTS.index] },
        () => ''
      )
      expect(
        resolvesLayoutOwnerBeforeModules(`${defaultOnBanner}require("./chunks/shared.js")`)
      ).toBe(true)

      process.env.ORCA_LAYOUT_OWNER = 'window'
      const switchOffBanner = createMainEntryPostBanner(
        { fileName: 'index.js', moduleIds: [MAIN_BUILD_ENTRY_POINTS.index] },
        () => ''
      )
      expect(
        resolvesLayoutOwnerBeforeModules(`${switchOffBanner}require("./chunks/shared.js")`)
      ).toBe(false)
    } finally {
      if (previous === undefined) {
        delete process.env.ORCA_LAYOUT_OWNER
      } else {
        process.env.ORCA_LAYOUT_OWNER = previous
      }
    }
  })

  it('settles in orcad before anything imports the switch module', () => {
    // Every import orcad's entry runs up to and including the claim: esbuild evaluates them in order.
    const orcadMain = path.resolve(__dirname, '../orcad/main.ts')
    const specifiers = [
      ...readFileSync(orcadMain, 'utf8').matchAll(/^import\s[^']*?'([^']+)'/gm)
    ].map((match) => match[1])
    const claimIndex = specifiers.indexOf('../layout-owner/server-layout-owner-claim')
    expect(claimIndex).toBeGreaterThan(-1)
    for (const specifier of specifiers.slice(0, claimIndex + 1)) {
      const { metafile } = buildSync({
        entryPoints: [
          specifier.startsWith('.') ? path.resolve(path.dirname(orcadMain), specifier) : specifier
        ],
        bundle: true,
        platform: 'node',
        packages: 'external',
        write: false,
        metafile: true,
        logLevel: 'silent'
      })
      expect(
        Object.keys(metafile.inputs).filter((input) => input.includes('layout-owner-switch'))
      ).toEqual([])
    }
  })
})
