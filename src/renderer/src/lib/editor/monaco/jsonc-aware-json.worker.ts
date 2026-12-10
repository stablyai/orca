import { initialize } from 'monaco-editor/esm/vs/common/initialize.js'
import { JsoncAwareJSONWorker } from './jsonc-aware-json-worker-class'

// Same bootstrap as Monaco's json.worker entry, with the JSONC-aware worker class.
self.onmessage = () => {
  initialize((ctx, createData) => new JsoncAwareJSONWorker(ctx, createData))
}
