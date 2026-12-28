import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { resolveFilesystemRouteForHost } from '../providers/execution-host-provider-dispatch'
import { detectRepoFileIcon } from './repo-icon-file-detection'

const LOCAL_ROUTE = resolveFilesystemRouteForHost(LOCAL_EXECUTION_HOST_ID)

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2m0AAAAASUVORK5CYII=',
  'base64'
)

const tempDirs: string[] = []

function makeTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-repo-icon-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('detectRepoFileIcon', () => {
  it('tries later icon link hrefs when an earlier link is SVG, ICO, or remote', async () => {
    const htmlRepo = makeTempRepo()
    mkdirSync(join(htmlRepo, 'public', 'icons'), { recursive: true })
    writeFileSync(
      join(htmlRepo, 'public', 'favicon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
    )
    writeFileSync(join(htmlRepo, 'public', 'icons', 'brand-32.png'), PNG_1X1)
    writeFileSync(
      join(htmlRepo, 'index.html'),
      [
        '<!doctype html><html><head>',
        '<link rel="icon" href="https://cdn.example.com/favicon.png" />',
        '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />',
        '<link rel="icon" type="image/png" sizes="32x32" href="/icons/brand-32.png" />',
        '</head></html>'
      ].join('\n')
    )

    const htmlIcon = await detectRepoFileIcon(htmlRepo, LOCAL_ROUTE)
    expect(htmlIcon).toMatchObject({
      type: 'image',
      source: 'file',
      label: 'public/icons/brand-32.png'
    })

    const rootTsxRepo = makeTempRepo()
    mkdirSync(join(rootTsxRepo, 'app', 'routes'), { recursive: true })
    mkdirSync(join(rootTsxRepo, 'public', 'icons'), { recursive: true })
    writeFileSync(join(rootTsxRepo, 'public', 'icons', 'app.png'), PNG_1X1)
    writeFileSync(join(rootTsxRepo, 'public', 'icons', 'later.png'), PNG_1X1)
    writeFileSync(
      join(rootTsxRepo, 'app', 'routes', '__root.tsx'),
      [
        `export const links = () => [{ rel: 'icon', href: '/favicon.ico' }, { note: '<link rel="icon" href="/icons/later.png">', meta: { a: 1 }, rel: 'icon', type: 'image/png', href: '/icons/app.png', extra: { b: 2 } }]`,
        `export const Head = () => <link rel="icon" href="/icons/later.png" />`
      ].join('\n')
    )

    const tsxIcon = await detectRepoFileIcon(rootTsxRepo, LOCAL_ROUTE)
    expect(tsxIcon).toMatchObject({
      type: 'image',
      source: 'file',
      label: 'public/icons/app.png'
    })
  })
})
