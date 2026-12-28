import { readFile } from 'node:fs/promises'

// React Native Web 0.21.4 drops the catalog's className styling twice: the component forward
// lists omit className, so pick() discards it, and createDOMProps then overwrites domProps
// .className with the stylesheet class it resolved from `style` — which always carries the
// component's base class. Forwarding the prop and merging instead of overwriting restores both.
const FORWARDED_PROPS =
  /[\\/]react-native-web[\\/]dist[\\/](?:cjs[\\/])?modules[\\/]forwardedProps[\\/]index\.js$/
const CREATE_DOM_PROPS =
  /[\\/]react-native-web[\\/]dist[\\/](?:cjs[\\/])?modules[\\/]createDOMProps[\\/]index\.js$/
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
  }
}
