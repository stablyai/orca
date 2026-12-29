// LAB ONLY. node cut.mjs   in a checkout: takes out every import() of a module the server loads on use, and keeps its type.
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
const roots = new Set(
    JSON.parse(readFileSync(join(import.meta.dirname, 'late-roots.json'), 'utf8'))
  ),
  packages = ['opencc-js', '@anthropic-ai/claude-agent-sdk'],
  paths = JSON.parse(readFileSync('package.json', 'utf8')).imports ?? {},
  cut = new Set()
const target = (file, name) => {
  if (packages.some((p) => name === p || name.startsWith(`${p}/`))) {
    return name
  }
  let path = name.startsWith('.') ? join(dirname(file), name) : null
  for (const [key, value] of Object.entries(paths)) {
    const [head] = key.split('*'),
      to = typeof value === 'string' ? value : Object.values(value)[0]
    if (key.includes('*') && name.startsWith(head)) {
      path = normalize(String(to).replace('*', name.slice(head.length)))
    }
  }
  const stem = path?.replace(/\.[jt]s$/, '')
  return stem && [`${stem}.ts`, `${stem}/index.ts`].find((p) => roots.has(p) && existsSync(p))
}
let places = 0
for (const file of globSync('src/{main,shared}/**/*.ts')) {
  if (/\.(test|d)\.ts$/.test(file)) {
    continue
  }
  const text = readFileSync(file, 'utf8')
  const next = text.replace(
    /(typeof\s+)?\bimport\(\s*(['"])([^'"]+)\2\s*\)(?!\s*\.(?!then|catch|finally))/g,
    (all, type, _, name) => {
      const hit = type ? null : target(file, name)
      if (!hit) {
        return all
      }
      cut.add(hit)
      places++
      return `(null as unknown as Promise<typeof import('${name}')>)`
    }
  )
  if (next !== text) {
    writeFileSync(file, next)
  }
}
console.log(
  'took out',
  places,
  'imports of',
  cut.size,
  'modules;',
  roots.size + packages.length,
  'wanted'
)
