'use strict'

const { app } = require('electron')
const {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  realpathSync
} = require('node:fs')
const { basename, dirname, join } = require('node:path')
const { homedir } = require('node:os')

const name = 'Orca Terminal Preview'
const generatingCache =
  process.env.ORCA_GENERATE_COMPILE_CACHE === '1' &&
  existsSync(join(process.resourcesPath, 'node-compile-cache', '.generating'))
const parent = realpathSync(homedir())
const root = '.orca-vt-preview-1'
const base =
  basename(parent) === 'home' && basename(dirname(parent)) === root
    ? dirname(parent)
    : join(parent, root)
const home = join(base, 'home')
const data = join(base, 'data')
const bin = join(home, '.local', 'bin')
const scratch = join(home, 'Try-Orca')

function refuse() {
  process.stderr.write('Launch Orca Terminal Preview directly with its own profile.\n')
  process.exit(64)
}

if (
  process.platform !== 'darwin' ||
  !app.isPackaged ||
  (!generatingCache && process.argv.some((arg) => arg.startsWith('--user-data-dir'))) ||
  process.argv.some((arg) => /^(?:--profile-state-|--serve|serve$)/.test(arg))
) {
  refuse()
}
for (const path of [base, home, data, join(data, 'daemon'), join(home, '.local'), bin, scratch]) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (realpathSync(path) !== path) {
    refuse()
  }
}

for (const [source, target] of [
  ['try-vt', join(bin, 'try-vt')],
  ['private-bash-profile', join(home, '.bash_profile')],
  ['README.md', join(scratch, 'README.md')]
]) {
  if (!existsSync(target)) {
    try {
      copyFileSync(
        join(process.resourcesPath, 'terminal-preview', source),
        target,
        constants.COPYFILE_EXCL
      )
      if (source === 'try-vt') {
        chmodSync(target, 0o700)
      }
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error
      }
    }
  }
}

for (const key of Object.keys(process.env)) {
  if (
    /^(ORCA_|CLAUDE_|CODEX_|GEMINI_|ANTIGRAVITY_|OPENCODE_|GROK_|XDG_|ZDOTDIR$)/.test(key) &&
    ![
      'ORCA_BACKGROUND_LAUNCH',
      'ORCA_GENERATE_COMPILE_CACHE',
      'ORCA_DISABLE_BUN_AOT_RUNTIME'
    ].includes(key)
  ) {
    delete process.env[key]
  }
}
Object.assign(process.env, {
  HOME: home,
  SHELL: '/bin/bash',
  BASH_SILENCE_DEPRECATION_WARNING: '1',
  PATH: [
    bin,
    join(process.resourcesPath, 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin'
  ].join(':'),
  ORCA_CLI_INSTALL_PATH: join(bin, 'orca'),
  ORCA_DEV_MACOS_BUNDLE_ID: 'com.stablyai.orca.terminalpreview',
  ORCA_USER_DATA_PATH: data,
  ORCA_MAC_TERMINAL_PREVIEW: '1',
  ORCA_DISABLE_MACOS_LOGIN_SHELL: '1',
  ORCA_DIAGNOSTICS_DISABLED: '1'
})
app.setName(name)
app.setPath('home', home)
app.setPath('userData', data)
app.setPath('sessionData', data)
if (homedir() !== home || app.getPath('home') !== home || app.getPath('userData') !== data) {
  refuse()
}
process.chdir(scratch)
require('./index.js')
