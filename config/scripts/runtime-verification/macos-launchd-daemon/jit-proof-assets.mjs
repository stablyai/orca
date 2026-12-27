// Release assets for the proof: the real JIT helper, and ones the app must refuse.
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const jitHost = require('../../macos/terminal-host-bundle/macos-daemon-jit-host-bundle.cjs')
const {
  readPlist,
  writePlist
} = require('../../macos/terminal-host-bundle/macos-terminal-host-bundle.cjs')
const run = (program, args) =>
  execFileSync(program, args, { stdio: ['ignore', 'inherit', 'inherit'] })

const EXITS = 'int main(void) { return 1; }\n'
const HANGS =
  '#include <signal.h>\n#include <unistd.h>\nint main(void) { signal(SIGTERM, SIG_IGN); for (;;) pause(); }\n'
const leavesMark = (path) =>
  `#include <fcntl.h>\nint main(void) { open(${JSON.stringify(path)}, O_CREAT | O_WRONLY, 0600); return 1; }\n`

/** Flips one byte of machine code and keeps the signature, so only a full check can notice. */
function alterCodeInPlace(binary) {
  const layout = execFileSync('/usr/bin/otool', ['-l', binary], { encoding: 'utf8' })
  const text = /sectname __text\n[^]*?size (0x[0-9a-f]+)\n\s+offset (\d+)/.exec(layout)
  if (!text) {
    throw new Error(`${binary} has no code section`)
  }
  const bytes = readFileSync(binary)
  bytes[Number(text[2]) + Math.floor(Number(text[1]) / 2)] ^= 0xff
  writeFileSync(binary, bytes)
  const verified = spawnSync('/usr/bin/codesign', ['--verify', '--strict', binary], {
    encoding: 'utf8'
  })
  if (!verified.stderr.includes('code or signature have been modified')) {
    throw new Error(`${binary} was not altered as intended: ${verified.stderr}`)
  }
}

export async function buildProofAssets({
  scratch,
  nodeHelper,
  runtimePath,
  version,
  entitlementsPath,
  signCode,
  ranMarker,
  pack
}) {
  const work = join(scratch, 'jit-assets')
  const assets = join(scratch, 'assets')
  const compile = (name, source) => {
    const file = join(work, `${name}.c`)
    writeFileSync(file, source)
    run('/usr/bin/cc', ['-o', join(work, name), file])
    return join(work, name)
  }
  mkdirSync(work, { recursive: true })
  const packTar = (name, tar) => pack(tar, join(assets, name))
  const packBundle = (name, bundle) => {
    const tar = join(work, `${name}.tar`)
    jitHost.archiveMacDaemonJitHost(bundle, tar)
    packTar(name, tar)
    rmSync(tar)
  }
  /** A bundle with a valid signature, optionally with a different sealed Info.plist. */
  const build = async (name, runtime, info = {}) => {
    const bundle = join(work, name, 'Orca Agents.app')
    await jitHost.buildMacDaemonJitHost({
      nodeHelper,
      runtimePath: runtime,
      bundle,
      entitlementsPath,
      signCode: () => {}
    })
    const plist = join(bundle, 'Contents/Info.plist')
    writePlist(plist, { ...readPlist(plist), CFBundleShortVersionString: version, ...info })
    signCode(bundle, { entitlements: entitlementsPath })
    return bundle
  }
  const jitHelper = await build('good', runtimePath)
  packBundle('good', jitHelper)
  const marks = compile('marks', leavesMark(ranMarker))
  packBundle('control', await build('control', marks))
  packBundle('older', await build('older', marks, { CFBundleShortVersionString: '1.0.0' }))
  packBundle('not-jit', await build('not-jit', marks, { OrcaAgentsRuntime: 'node' }))
  packBundle('broken-exits', await build('broken-exits', compile('exits', EXITS)))
  packBundle('broken-hangs', await build('broken-hangs', compile('hangs', HANGS)))

  const altered = await build('altered', runtimePath)
  run('/bin/cp', [marks, join(altered, 'Contents/MacOS/Orca Agents')])
  packBundle('altered', altered)
  const alteredInfo = await build('altered-info', marks, { CFBundleShortVersionString: '1.0.0' })
  const alteredPlist = join(alteredInfo, 'Contents/Info.plist')
  writePlist(alteredPlist, { ...readPlist(alteredPlist), CFBundleShortVersionString: version })
  packBundle('altered-info', alteredInfo)
  const adHoc = await build('ad-hoc', marks)
  run('/usr/bin/codesign', ['--force', '--sign', '-', adHoc])
  packBundle('ad-hoc', adHoc)
  // Their outer seal and main program stay valid, so only checking the nested code can refuse them.
  for (const nested of ['orca-terminal-host', 'orca-process-query']) {
    const modified = await build(`altered-nested-${nested}`, marks)
    alterCodeInPlace(join(modified, 'Contents/MacOS', nested))
    packBundle(`altered-nested-${nested}`, modified)
    const replaced = await build(`replaced-nested-${nested}`, marks)
    const program = join(replaced, 'Contents/MacOS', nested)
    run('/bin/cp', [marks, program])
    run('/usr/bin/codesign', ['--force', '--sign', '-', program])
    packBundle(`replaced-nested-${nested}`, replaced)
  }

  const evil = join(work, 'evil')
  mkdirSync(evil)
  writeFileSync(join(evil, 'file'), 'escaped')
  const escaped = `${ranMarker}.escaped`
  const packEntry = (name, args) => {
    const tar = join(work, `${name}.tar`)
    run('/usr/bin/tar', ['--format', 'ustar', '-P', '-cf', tar, '-C', evil, ...args])
    packTar(name, tar)
  }
  packEntry('parent-path', ['-s', '|^file$|../../../../file|', 'file'])
  appendFileSync(escaped, 'escaped')
  packEntry('absolute-path', [escaped])
  rmSync(escaped)
  run('/bin/ln', ['-s', dirname(ranMarker), join(evil, 'Orca Agents.app')])
  packEntry('symlink', ['Orca Agents.app'])
  return { assets, jitHelper }
}
