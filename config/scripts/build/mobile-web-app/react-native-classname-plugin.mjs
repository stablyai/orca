import { readFile } from 'node:fs/promises'

// React Native Web 0.21.4 drops the catalog's className styling twice: the component forward
// lists omit className, so pick() discards it, and createDOMProps then overwrites domProps
// .className with the stylesheet class it resolved from `style` — which always carries the
// component's base class. Forwarding the prop and merging instead of overwriting restores both.
const FORWARDED_PROPS =
  /[\\/]react-native-web[\\/]dist[\\/](?:cjs[\\/])?modules[\\/]forwardedProps[\\/]index\.js$/
const CREATE_DOM_PROPS =
  /[\\/]react-native-web[\\/]dist[\\/](?:cjs[\\/])?modules[\\/]createDOMProps[\\/]index\.js$/
const CREATE_CSS_STYLE_SHEET =
  /[\\/]react-native-web[\\/]dist[\\/](?:cjs[\\/])?exports[\\/]StyleSheet[\\/]dom[\\/]createCSSStyleSheet\.js$/
// The class assignment is the block immediately before the inline-style one; that tail is what
// tells it apart from createDOMProps' other `if (x) { domProps.x = x }` blocks.
const CLASS_ASSIGNMENT =
  /(if \((\w+)\) \{\n(\s*)domProps\.\2 = \2;\n\s*\}\n)(\s*if \(\w+\) \{\n\s*domProps\.style = )/

export const reactNativeWebClassNamePlugin = {
  name: 'react-native-web-classname',
  setup(build) {
    build.onLoad({ filter: FORWARDED_PROPS }, async ({ path }) => {
      const source = await readFile(path, 'utf8')
      const form = source.includes('exports.defaultProps')
        ? 'exports.defaultProps.className = true;'
        : 'defaultProps.className = true;'
      return { loader: 'js', contents: `${source}\n${form}\n` }
    })
    build.onLoad({ filter: CREATE_DOM_PROPS }, async ({ path }) => {
      const source = await readFile(path, 'utf8')
      return {
        loader: 'js',
        contents: source.replace(
          CLASS_ASSIGNMENT,
          (_match, block, name, _indent, tail) =>
            `${block.replace(
              `domProps.${name} = ${name};`,
              `domProps.${name} = domProps.${name} ? ${name} + ' ' + domProps.${name} : ${name};`
            )}${tail}`
        )
      }
    })
    build.onLoad({ filter: CREATE_CSS_STYLE_SHEET }, async ({ path }) => {
      const source = await readFile(path, 'utf8')
      // RN-web 0.21.4 inserts its base and atomic rules unlayered, and an unlayered normal
      // declaration outranks Tailwind's layered utilities — the slider's flex-row stays column and
      // its absolute thumb stays relative. Wrapping every inserted rule in the rn-web layer, which
      // the sheet's first-child position declares before utilities, puts the defaults below the
      // catalog utilities; inline style overrides still win over both.
      return {
        loader: 'js',
        contents: source.replace(
          'return element.sheet;',
          `var layerSheet = element.sheet;
    var insertRnWebRule = layerSheet.insertRule.bind(layerSheet);
    layerSheet.insertRule = function (cssText, position) {
      return insertRnWebRule('@layer rn-web{' + cssText + '}', position);
    };
    return layerSheet;`
        )
      }
    })
  }
}
