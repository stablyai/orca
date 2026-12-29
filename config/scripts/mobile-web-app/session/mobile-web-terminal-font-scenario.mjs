import { readFileSync } from 'node:fs'

const FONT_KEY = 'orca:terminalFont'
const repoFile = (path) => readFileSync(new URL(`../../../../${path}`, import.meta.url))
// Geist is proportional, so its W is wider than any mono cell. The icon font has no Latin at all
// and is over a megabyte, so the page has to join several ranges of it.
const FONT_FILES = {
  'font-1.ttf': repoFile('docs/site/src/assets/fonts/Geist-Regular.ttf'),
  'font-2.woff2': repoFile('mobile/assets/fonts/SymbolsNerdFontMono-Regular.woff2')
}
// The shell's range (BRIDGE_TERMINAL_FONT_CHUNK_BYTES); the page steps by its own, so a drift fails the load.
const SHELL_CHUNK_BYTES = 384 * 1024

const terminalFont = (page) =>
  page.evaluate(() => {
    const rows = document.querySelector('.xterm-rows')
    const { fontFamily, fontSize } = getComputedStyle(rows)
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.font = `${fontSize} ${fontFamily}`
    return {
      family: fontFamily,
      wideLetter: ctx.measureText('W').width,
      importedFaces: [...document.fonts].filter((face) =>
        face.family.includes('Orca Imported Font')
      ).length
    }
  })

// Settings is the phone app's own screen over a page that stays mounted, so the page learns of an
// import or a removal only from republished storage; it once kept the font it loaded with.
export const importedTerminalFontScenario = (initialRoute) => ({
  id: 'session-imported-terminal-font',
  routes: ['/h/[hostId]/session/[worktreeId]'],
  initialRoute,
  domTerminal: true,
  initialStorage: { 'orca:defaultSessionView': 'terminal' },
  answerNativeVerb(frame) {
    if (frame.method !== 'native.font.read') {
      return undefined
    }
    const file = FONT_FILES[frame.params.fileName]
    return {
      size: file.length,
      base64: file
        .subarray(frame.params.offset, frame.params.offset + SHELL_CHUNK_BYTES)
        .toString('base64')
    }
  },
  async run({ page, post, init, settle }) {
    const leadsWithImported = (leads) =>
      page.waitForFunction((expected) => {
        const rows = document.querySelector('.xterm-rows')
        return (
          rows !== null &&
          getComputedStyle(rows).fontFamily.includes('Orca Imported Font') === expected
        )
      }, leads)
    const republish = async (choice) => {
      await post({
        ...init,
        storage: { ...init.storage, ...(choice ? { [FONT_KEY]: JSON.stringify(choice) } : {}) },
        refreshTerminalShortcuts: true
      })
    }
    await page.locator('.xterm-rows').waitFor()
    await settle()
    const picked = await terminalFont(page)
    if (picked.importedFaces !== 0 || picked.family.includes('Orca Imported Font')) {
      throw new Error(`A terminal with no imported font draws "${picked.family}"`)
    }

    await republish({ name: 'Geist', fileName: 'font-1.ttf' })
    await leadsWithImported(true)
    const imported = await terminalFont(page)
    if (!/^"?Orca Imported Font/.test(imported.family)) {
      throw new Error(`The imported font does not lead "${imported.family}"`)
    }
    if (!imported.family.endsWith(picked.family)) {
      throw new Error(`"${imported.family}" lost the picked font's stack "${picked.family}"`)
    }
    if (!(imported.wideLetter > picked.wideLetter)) {
      throw new Error(
        `W is ${imported.wideLetter}px in the imported font and ${picked.wideLetter}px without it`
      )
    }

    // Another file replaces the first; a glyph it lacks is still the picked font's.
    await republish({ name: 'Icons', fileName: 'font-2.woff2' })
    await page.waitForFunction((previous) => {
      const family = getComputedStyle(document.querySelector('.xterm-rows')).fontFamily
      return family.includes('Orca Imported Font') && family !== previous
    }, imported.family)
    await settle()
    const symbols = await terminalFont(page)
    if (symbols.wideLetter !== picked.wideLetter) {
      throw new Error(
        `W is ${symbols.wideLetter}px under a font without Latin, ${picked.wideLetter}px in the picked font`
      )
    }
    if (symbols.importedFaces !== 1) {
      throw new Error(`${symbols.importedFaces} imported faces are loaded, not the current one`)
    }

    await republish(null)
    await leadsWithImported(false)
    await settle()
    const removed = await terminalFont(page)
    if (removed.family !== picked.family || removed.importedFaces !== 0) {
      throw new Error(
        `After removal the terminal draws "${removed.family}" with ${removed.importedFaces} imported face(s)`
      )
    }
  }
})
