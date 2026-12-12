import type { WebContents } from 'electron'

/** The default worktree chord is select-to-start in a field, so Orca takes it only off fields. */
export async function verifyGrabWorktreeChord(
  page: WebContents,
  forwarded: string[],
  chord: (key: string, shift: boolean) => Promise<void>
) {
  const press = async (setup: string): Promise<{ forwarded: string[]; pageSaw: unknown }> => {
    await page.executeJavaScript(
      `${setup};window.getSelection().removeAllRanges();window.__pageKeys=[]`
    )
    forwarded.length = 0
    await chord('Up', true)
    return {
      forwarded: [...forwarded],
      pageSaw: await page.executeJavaScript("window.__pageKeys.includes('ArrowUp')")
    }
  }
  return {
    offField: await press("document.getElementById('buy').focus()"),
    inField: await press("document.getElementById('search').focus()")
  }
}
