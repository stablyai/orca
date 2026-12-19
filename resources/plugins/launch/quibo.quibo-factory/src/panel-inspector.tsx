import { Code, Collapsible, Stack, Text } from 'orca'
import type { PanelFailure } from './panels-protocol'

function Stream({ name, text }: { name: string; text: string }) {
  return text ? (
    <Stack gap="xs">
      <Text muted size="sm">
        {name}
      </Text>
      <Code block>{text}</Code>
    </Stack>
  ) : null
}

/** Closed by default: the title already says which script run broke and how. */
export function Inspector({ failures }: { failures: PanelFailure[] }) {
  return failures.map(({ verb, reason, stderr, stdout }) => (
    <Collapsible key={verb} title={`--${verb} ${reason.slice(0, 120)}`}>
      <Stack gap="sm">
        {stderr || stdout ? null : <Text muted>The script printed nothing.</Text>}
        <Stream name="stderr" text={stderr} />
        <Stream name="stdout" text={stdout} />
      </Stack>
    </Collapsible>
  ))
}
