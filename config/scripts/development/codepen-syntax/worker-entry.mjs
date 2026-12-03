import { Registry, parseRawGrammar } from 'vscode-textmate'
import { createOnigScanner, createOnigString, loadWASM } from 'vscode-oniguruma'
import { grammarUrls, onigUrl, roots, injections, themes, palette } from 'codepen-assets'
import refinement from 'codepen-refine'

let onig
const registries = new Map()

function registryFor(variant) {
  if (!registries.has(variant)) {
    onig ??= fetch(onigUrl).then(async (response) => {
      if (!response.ok) {
        throw new Error('Cannot load CodePen TextMate engine')
      }
      await loadWASM(await response.arrayBuffer())
      return { createOnigScanner, createOnigString }
    })
    registries.set(
      variant,
      new Registry({
        theme: themes[variant],
        onigLib: onig,
        loadGrammar: async (scope) => {
          if (!Object.hasOwn(grammarUrls, scope)) {
            return null
          }
          const response = await fetch(grammarUrls[scope])
          if (!response.ok) {
            throw new Error(`Cannot load CodePen grammar: ${scope}`)
          }
          return parseRawGrammar(await response.text(), `${scope}.json`)
        },
        getInjections: (scope) => injections[scope] ?? []
      })
    )
  }
  return registries.get(variant)
}

async function classify(source, language, variant) {
  if (source.length > refinement.maximumDocumentLength || !Object.hasOwn(roots, language)) {
    return []
  }
  const registry = registryFor(variant)
  const grammar = await registry.loadGrammar(roots[language])
  if (!grammar) {
    return []
  }
  const colorMap = registry.getColorMap().map((color) => color?.slice(1).toLowerCase())
  const runs = []
  const colors = new Uint16Array(source.length)
  const fonts = new Uint8Array(source.length)
  let state = null
  let offset = 0
  for (const line of source.split('\n')) {
    if (line.length <= 1_000) {
      const row = grammar.tokenizeLine2(line.replace(/\r$/, ''), state, 50)
      state = row.ruleStack
      for (let index = 0; index < row.tokens.length; index += 2) {
        const start = offset + row.tokens[index]
        const end = offset + (row.tokens[index + 2] ?? line.length)
        const metadata = row.tokens[index + 1]
        colors.fill((metadata >>> 15) & 0x1ff, start, end)
        fonts.fill((metadata >>> 11) & 0xf, start, end)
      }
    } else {
      state = null
    }
    offset += line.length + 1
  }
  const styles = new Map(colorMap.flatMap((color, index) => (color ? [[color, index]] : [])))
  for (const span of await refinement.refine(source, language).catch(() => [])) {
    const color = palette[span.role].slice(1)
    if (!styles.has(color)) {
      styles.set(color, colorMap.length)
      colorMap.push(color)
    }
    colors.fill(styles.get(color), span.start, span.end)
    if (span.fontStyle === 'annotation' || (variant === 'italics' && span.fontStyle)) {
      const italic = span.fontStyle === 'normal' ? 0 : 1
      for (let index = span.start; index < span.end; index++) {
        fonts[index] = (fonts[index] & ~1) | italic
      }
    }
  }
  let start = 0
  for (let end = 1; end <= source.length; end++) {
    if (colors[start] !== colors[end] || fonts[start] !== fonts[end]) {
      const color = colorMap[colors[start]]
      if (color) {
        runs.push({ start, end, color, font: fonts[start] })
      }
      start = end
    }
  }
  return runs
}

self.onmessage = async ({ data: { id, source, language, variant } }) => {
  try {
    self.postMessage({ id, spans: await classify(source, language, variant) })
  } catch (error) {
    self.postMessage({ id, error: String(error) })
  }
}
