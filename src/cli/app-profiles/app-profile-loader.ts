// A profile app's own app folder. Electron 45 reads no asar archive through a link, so a profile
// has no app.asar link: Electron loads Resources/app, which runs the default app's real app.asar.
// The files never change, so an Orca update needs no new signature (and no Keychain prompt).
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const PROFILE_LOADER_DIR = 'app'
const PROFILE_LOADER_PACKAGE = `${JSON.stringify({ name: 'orca', private: true, main: 'boot.js' }, null, 2)}\n`
const PROFILE_LOADER_BOOT = `'use strict'
// Orca profile app loader: runs the default app's code from its real app.asar, which the
// app.asar.unpacked link sits next to. Name and version come from there, as for the default app.
const { app } = require('electron')
const { dirname, join } = require('node:path')
const { realpathSync } = require('node:fs')
const asar = join(dirname(realpathSync(join(process.resourcesPath, 'app.asar.unpacked'))), 'app.asar')
const pkg = require(join(asar, 'package.json'))
app.setAppPath(asar)
app.setVersion(pkg.version)
app.name = pkg.productName || pkg.name
require(join(asar, pkg.main))
`

/** Writes the loader (PROFILE_LOADER_DIR) into the profile's Resources folder. */
export function writeProfileLoader(resources: string): void {
  const dir = join(resources, PROFILE_LOADER_DIR)
  mkdirSync(dir)
  writeFileSync(join(dir, 'package.json'), PROFILE_LOADER_PACKAGE)
  writeFileSync(join(dir, 'boot.js'), PROFILE_LOADER_BOOT)
}
