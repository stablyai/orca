import type { Root as HtmlRoot } from 'hast'
import type { Root } from 'mdast'
import remarkParse from 'remark-parse'
import { unified, type PluggableList, type Processor } from 'unified'
import type { VFile } from 'vfile'

// Attaching plugins costs more than a short parse. A processor is freed with its plugin list.
const remarkProcessors = new WeakMap<PluggableList, Processor<Root, Root, Root>>()
const rehypeProcessors = new WeakMap<PluggableList, Processor<undefined, HtmlRoot, HtmlRoot>>()

// A last step that types what `runSync` returns; it changes nothing.
const endsInRoot = () => (tree: Root) => tree
const endsInHtmlRoot = () => (tree: HtmlRoot) => tree

export function sharedRemarkProcessor(plugins: PluggableList): Processor<Root, Root, Root> {
  const known = remarkProcessors.get(plugins)
  if (known) {
    return known
  }
  const processor = unified().use(remarkParse).use(plugins).use(endsInRoot)
  remarkProcessors.set(plugins, processor)
  return processor
}

/** One plugin that runs all of `plugins`, for a renderer that attaches its plugins on every render. */
export function sharedRemarkPlugin(
  plugins: PluggableList,
  parsed?: { source: string; tree: Root }
): (this: Processor) => (tree: Root, file: VFile) => Root {
  const processor = sharedRemarkProcessor(plugins)
  return function () {
    // Transforms mutate mdast; each render owns a fresh copy of the pristine parse.
    this.parser = (source, file) =>
      parsed?.source === source ? structuredClone(parsed.tree) : processor.parse(file)
    return (tree, file) => processor.runSync(tree, file)
  }
}

/** `sharedRemarkPlugin` for plugins that change the HTML tree. */
export function sharedRehypePlugin(
  plugins: PluggableList
): () => (tree: HtmlRoot, file: VFile) => HtmlRoot {
  let processor = rehypeProcessors.get(plugins)
  if (!processor) {
    processor = unified().use(plugins).use(endsInHtmlRoot)
    rehypeProcessors.set(plugins, processor)
  }
  const shared = processor
  return () => (tree, file) => shared.runSync(tree, file)
}
