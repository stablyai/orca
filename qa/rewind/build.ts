// bundles the capture and restore code of a checkout for Node: bun build.ts <checkout> <out folder>
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
const src = resolve(process.argv[2]), out = resolve(process.argv[3]), C = join(src, 'src/main/native-chat/checkpoints'), LIB = 'qa-rewind-lib'
const lib = `export { RewindCheckpointService, turnCheckpointRef } from ${JSON.stringify(join(C, 'rewind-checkpoint-service.ts'))}
export { sqliteCheckpointStorage } from ${JSON.stringify(join(C, 'rewind-checkpoint-sqlite-storage.test-fixture.ts'))}`
const plugin = { name: 'checkout', setup(b: any) {
  b.onResolve({ filter: /^@orca\// }, ({ path }: any) => { const [, pkg, sub] = path.split('/'); const f = [sub ?? 'index', sub ?? 'run-process'].map((n) => join(src, 'src/packages', pkg, 'src', n + '.ts')).find(existsSync); if (!f) throw new Error('no file for ' + path); return { path: f } })
  b.onResolve({ filter: /^qa-rewind-lib$/ }, () => ({ path: LIB, namespace: 'qa' })); b.onLoad({ filter: /.*/, namespace: 'qa' }, () => ({ contents: lib, loader: 'ts', resolveDir: src }))
} }
for (const [entry, name] of [[LIB, 'lib.cjs'], [join(src, 'src/main/worker-thread-child-process/worker-thread-child-process-entry.ts'), 'worker-thread-child-process-entry.js']]) {
  const r = await Bun.build({ entrypoints: [entry], target: 'node', format: 'cjs', plugins: [plugin], throw: false }); if (!r.success) { for (const l of r.logs) console.log(String(l)); process.exit(1) }
  // the bundle looks for its worker beside the source file that starts it
  await Bun.write(name === 'lib.cjs' ? join(out, name) : join(src, 'src/main/worker-thread-child-process', name), r.outputs[0]); console.log(`${name} ${r.outputs[0].size} bytes`)
}
