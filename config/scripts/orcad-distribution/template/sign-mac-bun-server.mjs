#!/usr/bin/env node
// Signs the Mac files of a Bun server template and records their new hashes. It runs none of them, because
// it runs beside signing secrets.
//   node sign-mac-bun-server.mjs --template out/orcad-template --identity <sha1> --team-id <team>
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const require = createRequire(import.meta.url)
const {
  findOrcadTemplateMachOFiles,
  orcadTemplateMacEntitlements,
  resealOrcadTemplateManifest
} = require('./packaged-orcad-template.cjs')

const ENTITLEMENTS = join(import.meta.dirname, '../../../../resources/build/entitlements.mac.plist')

const { values } = parseArgs({
  options: {
    template: { type: 'string' },
    identity: { type: 'string' },
    'team-id': { type: 'string' }
  }
})
const { identity, 'team-id': teamId } = values
if (!values.template || !identity || !teamId) {
  throw new Error(
    'Usage: sign-mac-bun-server.mjs --template <dir> --identity <sha1> --team-id <team>'
  )
}
const template = resolve(values.template)
const codesign = (args) => execFileSync('/usr/bin/codesign', args, { stdio: 'inherit' })

const files = findOrcadTemplateMachOFiles(template)
if (!files.some((file) => basename(file) === 'orcad')) {
  throw new Error(`${template} holds no Mac server`)
}
for (const file of files) {
  const path = join(template, ...file.split('/'))
  const entitlements = orcadTemplateMacEntitlements(path, ENTITLEMENTS)
  codesign([
    '--force',
    '--sign',
    identity,
    '--options',
    'runtime',
    '--timestamp',
    ...(entitlements
      ? ['--identifier', 'com.stablyai.orca.server', '--entitlements', entitlements]
      : []),
    path
  ])
  codesign([
    '--verify',
    '--strict',
    '-R',
    `=anchor apple generic and certificate leaf[subject.OU] = "${teamId}"`,
    path
  ])
}
resealOrcadTemplateManifest(template, files)
console.log(`[sign-mac-bun-server] signed ${files.length} files`)
