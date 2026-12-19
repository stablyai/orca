import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import {
  pluginLanguageResourceId,
  type PluginLanguagePackRegistration
} from '../../../../../shared/plugins/artifacts/plugin-language-pack-artifact'
import { setRendererPluginLanguagePacks, setRendererUiLanguage } from '@/i18n/i18n'
import { BrowserAnimatedVisual } from '../browser-storyboard/BrowserAnimatedVisual'
import { EditorAnimatedVisual } from '../editor-storyboard/EditorAnimatedVisual'

const EXPECTED_EDITOR_STYLE_CSS =
  '[data-slash-menu] [data-slash-row].slash-active { background: rgba(24,24,27,0.07); box-shadow: inset 0 0 0 1px rgba(24,24,27,0.06); } [data-md-active-line][data-role="active"] { color: rgb(113 113 122); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; } [data-md-active-line][data-role="h1"] { color: inherit; font-family: inherit; font-size: 18px; font-weight: 700; letter-spacing: -0.01em; line-height: 1.2; margin-top: 6px; } [data-md-caret] { display: inline-block; width: 1.5px; height: 1em; background: currentColor; vertical-align: -2px; margin-left: 1px; animation: md-caret-blink 1.05s steps(1) infinite; } @keyframes md-caret-blink { 0%, 50% { opacity: 1 } 51%, 100% { opacity: 0 } } @keyframes md-block-in { from { opacity: 0; transform: translateY(-2px); } to { opacity: 1; transform: none; } } @keyframes md-cursor-ripple { 0% { transform: scale(0.4); opacity: 0.9; } 100% { transform: scale(1.4); opacity: 0; } } [data-clicking="1"] [data-cursor-ripple] { animation: md-cursor-ripple 460ms ease-out forwards; }'

const EXPECTED_BROWSER_STYLE_CSS =
  '@keyframes browserFlash { 0% { opacity: 0; } 20% { opacity: 0.85; } 100% { opacity: 0; } } @keyframes browserTabIn { from { opacity: 0; transform: translateY(-2px); } to { opacity: 1; transform: none; } } @keyframes browserViewIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }'

const EDITOR_STYLE_SENTINEL = '/* SENTINEL_EDITOR_STYLE_OVERRIDE */'
const BROWSER_STYLE_SENTINEL = '/* SENTINEL_BROWSER_STYLE_OVERRIDE */'
const EDITOR_COPY_SENTINEL = 'SENTINEL_LAUNCH_PLAN_TITLE'
const BROWSER_COPY_SENTINEL = 'SENTINEL_BROWSER_VERIFIED_LINE'

function createMockLanguagePack(): PluginLanguagePackRegistration {
  const id = 'plugin:test-publisher.test-pack/fr-FR' as const
  return {
    id,
    resourceLanguage: pluginLanguageResourceId(id),
    pluginKey: 'test-publisher.test-pack',
    locale: 'fr-FR',
    coverage: 100,
    catalog: {
      auto: {
        components: {
          feature: {
            wall: {
              EditorAnimatedVisual: {
                '5a55c00a81': EDITOR_COPY_SENTINEL,
                e16479c1c5: EDITOR_STYLE_SENTINEL
              },
              BrowserAnimatedVisual: {
                eb88125c6f: BROWSER_COPY_SENTINEL,
                '1bec24acc1': BROWSER_STYLE_SENTINEL
              }
            }
          }
        }
      }
    }
  }
}

function extractSingleStyleContent(markup: string): string {
  const matches = [...markup.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
  expect(matches).toHaveLength(1)
  return matches[0][1]
}

afterEach(async () => {
  setRendererPluginLanguagePacks([])
  await setRendererUiLanguage('en')
})

describe('tour visual inline styles ignore language pack overrides', () => {
  it('keeps EditorAnimatedVisual and BrowserAnimatedVisual <style> text static when a plugin language pack is active', async () => {
    const pack = createMockLanguagePack()
    setRendererPluginLanguagePacks([pack])
    await setRendererUiLanguage(pack.id)

    const editorMarkup = renderToStaticMarkup(<EditorAnimatedVisual reducedMotion />)
    expect(editorMarkup).toContain(EDITOR_COPY_SENTINEL)
    const editorStyle = extractSingleStyleContent(editorMarkup)
    expect(editorStyle).toBe(EXPECTED_EDITOR_STYLE_CSS)
    expect(editorStyle).not.toContain(EDITOR_STYLE_SENTINEL)

    const browserMarkup = renderToStaticMarkup(<BrowserAnimatedVisual reducedMotion />)
    expect(browserMarkup).toContain(BROWSER_COPY_SENTINEL)
    const browserStyle = extractSingleStyleContent(browserMarkup)
    expect(browserStyle).toBe(EXPECTED_BROWSER_STYLE_CSS)
    expect(browserStyle).not.toContain(BROWSER_STYLE_SENTINEL)
  })
})
