// check-template.mjs <template>: every file its own manifest names, all problems at once.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.argv[2]
const manifest = JSON.parse(readFileSync(join(dir, 'orcad-template.json'), 'utf8'))
const wanted = Object.entries(manifest.commonSha256).map(([name, sum]) => [name, sum])
for (const [target, { files }] of Object.entries(manifest.targets)) {
  for (const [name, sum] of Object.entries(files)) {
    wanted.push([join('targets', target, name), sum])
  }
}
const bad = wanted.flatMap(([name, sum]) => {
  const path = join(dir, name)
  if (!existsSync(path)) {
    return [`missing ${name}`]
  }
  return createHash('sha256').update(readFileSync(path)).digest('hex') === sum ? [] : [`changed ${name}`]
})
console.log(`template: schema ${manifest.schemaVersion}, ${wanted.length} files, targets ${Object.keys(manifest.targets)}, ${bad.length} problems`)
for (const line of bad) {
  console.log(line)
}
process.exit(bad.length === 0 && wanted.length > 0 ? 0 : 1)
