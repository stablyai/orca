const EXIT_DETAIL_LINES = 3
const JAVA_STACK_FRAME = /^(at \S+\(|\.\.\. \d+ more$)/

// The emulator and scrcpy print their reason last, e.g. a missing system image then "FATAL | Cannot
// find AVD system path"; scrcpy follows its own with stack frames.
export function processExitDetail(output: string): string {
  return output
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line && !JAVA_STACK_FRAME.test(line))
    .slice(-EXIT_DETAIL_LINES)
    .join('\n')
}
