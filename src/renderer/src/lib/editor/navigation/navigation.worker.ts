import { queries, type NavigationRequest } from './navigation-queries'
import { enableTreeReuse } from './tree-sitter-runtime'

enableTreeReuse()
globalThis.onmessage = async ({ data }: MessageEvent<NavigationRequest>) => {
  const { id, name, args } = data
  try {
    const result: unknown = await Reflect.apply(queries[name], undefined, args)
    globalThis.postMessage({ id, result })
  } catch {
    globalThis.postMessage({ id, failed: true })
  }
}
