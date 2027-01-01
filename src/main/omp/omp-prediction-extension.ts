import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writePiExtensionFile } from '../pi/rpc/launch/pi-extension-file'
import { predictionExtensionSource } from '../pi/rpc/background-work/prediction-extension-source'

export async function prepareOmpPrediction(dataDirectory: string) {
  const root = join(dataDirectory, 'omp-native-chat')
  const source = `${predictionExtensionSource(true)}
export default function(pi) {
  installPredictions(pi, process.env.ORCA_OMP_PREDICTION_DIR)
}
`
  const extension = await writePiExtensionFile(root, 'orca-prediction.ts', source)
  return { extension, directory: join(root, randomUUID()) }
}
