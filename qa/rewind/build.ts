// bundles the capture and restore code of a checkout for Node: bun build.ts <checkout> <out folder>
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
const src = resolve(process.argv[2]), out = resolve(process.argv[3]), C = join(src, 'src/main/native-chat/checkpoints'), LIB = 'qa-rewind-lib'
const lib = `export { RewindCheckpointService, turnCheckpointRef } from ${JSON.stringify(join(C, 'rewind-checkpoint-service.ts'))}
export { sqliteCheckpointStorage } from ${JSON.stringify(join(C, 'rewind-checkpoint-sqlite-storage.test-fixture.ts'))}
export { classifyProjectDriveLetters } from ${JSON.stringify(join(src, 'src/main/wsl/filesystem/wsl-mapped-drive-verification.ts'))}
export { blockedWslDistroForPath } from ${JSON.stringify(join(src, 'src/main/wsl/filesystem/wsl-path-blocked-distro.ts'))}`
// zod is the only package the bundle needs: the version and hash are those of the checkout's lockfile
const [, version, integrity] = /^  zod@([\d.]+):\r?\n    resolution: \{integrity: (sha512-[^}]+)\}/m.exec(readFileSync(join(src, 'pnpm-lock.yaml'), 'utf8'))!, zod = join(src, 'node_modules/zod')
if (!existsSync(join(zod, 'package.json'))) {
  const tgz = Buffer.from(await (await fetch(`https://registry.npmjs.org/zod/-/zod-${version}.tgz`)).arrayBuffer()); if ('sha512-' + createHash('sha512').update(tgz).digest('base64') !== integrity) throw new Error('zod is not the locked file')
  mkdirSync(zod, { recursive: true }); await Bun.write(join(src, 'zod.tgz'), tgz); const tar = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar', r = Bun.spawnSync([tar, '-xzf', join(src, 'zod.tgz'), '-C', zod, '--strip-components=1']); if (r.exitCode) throw new Error('tar: ' + r.stderr)
}
const plugin = { name: 'checkout', setup(b: any) {
  b.onResolve({ filter: /^@orca\// }, ({ path }: any) => { const [, pkg, sub] = path.split('/'); const f = [sub ?? 'index', sub ?? 'run-process'].map((n) => join(src, 'src/packages', pkg, 'src', n + '.ts')).find(existsSync); if (!f) throw new Error('no file for ' + path); return { path: f } })
  b.onResolve({ filter: /^qa-rewind-lib$/ }, () => ({ path: LIB, namespace: 'qa' })); b.onLoad({ filter: /.*/, namespace: 'qa' }, () => ({ contents: lib, loader: 'ts', resolveDir: src }))
} }
for (const [entry, name] of [[LIB, 'lib.cjs'], [join(src, 'src/main/worker-thread-child-process/worker-thread-child-process-entry.ts'), 'worker-thread-child-process-entry.js']]) {
  const r = await Bun.build({ entrypoints: [entry], target: 'node', format: 'cjs', plugins: [plugin], throw: false }); if (!r.success) { for (const l of r.logs) console.log(String(l)); process.exit(1) }
  // the bundle looks for its worker beside the source file that starts it
  await Bun.write(name === 'lib.cjs' ? join(out, name) : join(src, 'src/main/worker-thread-child-process', name), r.outputs[0]); console.log(`${name} ${r.outputs[0].size} bytes`)
}
