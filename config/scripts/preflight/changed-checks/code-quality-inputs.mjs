export const MODEL_LIST = 'src/main/agent-cli-update/agent-cli-model-requirements.json'
export const LINTABLE = /\.[cm]?[jt]sx?$/

export function isCodeQualityInput(file) {
  return file === MODEL_LIST || LINTABLE.test(file)
}
