import {
  Button,
  Callout,
  Code,
  EmptyState,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  Markdown,
  on,
  read,
  Row,
  set,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  type PanelContext
} from 'orca'
import {
  browse,
  busy,
  connect,
  context,
  create,
  error,
  files,
  folder,
  nextBodyOffset,
  nextOffset,
  openRecord,
  query,
  record,
  refresh,
  section,
  total,
  writes
} from './state'

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    on('workspace.changed', () => {
      void refresh()
    })
  )
  void refresh()
}

function Configure() {
  const selected = read(context)
  return (
    <Stack gap="md">
      <Heading level={3}>Knowledge folder</Heading>
      <Text>
        Choose an absolute folder on the computer where this bot runs. Knowledge files stay there;
        the plugin installation is separate.
      </Text>
      <Input
        label="Folder path"
        value={read(folder)}
        onChange={(value) => set(folder, value)}
        placeholder="Absolute path to your knowledge folder"
        disabled={read(busy)}
      />
      <Switch
        label="Create the folder if it does not exist"
        checked={read(create)}
        onChange={(value) => set(create, value)}
        disabled={read(busy)}
      />
      <Switch
        label="Allow bot sessions to save knowledge"
        checked={read(writes)}
        onChange={(value) => set(writes, value)}
        disabled={read(busy)}
      />
      <Button
        onPress={() => void connect()}
        disabled={read(busy) || !selected?.bot || !read(folder).trim()}
      >
        {selected?.binding ? 'Save configuration' : 'Connect folder'}
      </Button>
      <Callout title="Your files stay yours" icon="branch">
        <Text>
          Knowledge saves retain local Git history. No automatic pull, push, reset, or deletion.
          Changing this connection leaves the previous folder intact.
        </Text>
      </Callout>
    </Stack>
  )
}

function Browse() {
  const selected = read(context)
  const detail = read(record)
  if (!selected?.binding) {
    return (
      <Stack gap="md">
        <EmptyState
          icon="book"
          title="No knowledge folder connected"
          description="Connect a folder to give this bot durable, evidence-backed knowledge."
        />
        <Button onPress={() => set(section, 'configure')}>Connect knowledge folder</Button>
      </Stack>
    )
  }
  if (selected.binding.state !== 'ready') {
    return (
      <EmptyState
        icon="warning"
        title="Knowledge needs attention"
        description="The configured storage is not ready. Check its folder and configuration; missing data will not be recreated empty."
      />
    )
  }
  if (detail) {
    const selectedRow = read(files).find((item) => item.id === detail.id)
    return (
      <Stack gap="md">
        <Button variant="ghost" icon="collapse" onPress={() => set(record, null)}>
          Back to files
        </Button>
        <Heading level={3}>{detail.title}</Heading>
        <Code>{detail.path}</Code>
        <Text muted size="xs">
          Revision {detail.revision} · characters {detail.offset + 1}–
          {detail.offset + detail.body.length} · read-only
        </Text>
        <Markdown content={detail.body} />
        {detail.offset > 0 && selectedRow ? (
          <Button
            variant="outline"
            onPress={() => void openRecord(selectedRow, Math.max(0, detail.offset - 4000))}
            disabled={read(busy)}
          >
            Previous passage
          </Button>
        ) : null}
        {read(nextBodyOffset) !== null && selectedRow ? (
          <Button
            variant="outline"
            onPress={() => void openRecord(selectedRow, read(nextBodyOffset) ?? 0)}
            disabled={read(busy)}
          >
            Next passage
          </Button>
        ) : null}
        <Text muted size="xs">
          Ask the bot in chat to update this record. Files are inspected here, not edited.
        </Text>
      </Stack>
    )
  }
  return (
    <Stack gap="md">
      <Row gap="xs">
        <Input
          label="Search knowledge"
          labelHidden
          placeholder="Search knowledge"
          value={read(query)}
          onChange={(value) => set(query, value)}
          onSubmit={() => void browse()}
        />
        <IconButton
          icon="search"
          label="Search knowledge"
          onPress={() => void browse()}
          disabled={read(busy)}
        />
      </Row>
      <Text muted size="xs">
        {read(total)} current {read(total) === 1 ? 'record' : 'records'}
      </Text>
      {read(files).length ? (
        <List label="Knowledge files">
          {read(files).map((item) => (
            <ListItem
              key={item.id}
              icon={item.kind === 'page' ? 'file-text' : 'link'}
              title={item.title}
              description={`${item.path} · ${item.type}`}
              onPress={() => void openRecord(item)}
            />
          ))}
        </List>
      ) : (
        <EmptyState
          icon="book"
          title={read(query).trim() ? 'No matching records' : 'No current records yet'}
          description="The bot can create knowledge pages and evidence-backed claims through its tools."
        />
      )}
      {read(nextOffset) !== null ? (
        <Button variant="outline" onPress={() => void browse(true)} disabled={read(busy)}>
          Load more files
        </Button>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const selected = read(context)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Knowledge</Heading>
        <IconButton
          icon="refresh"
          label="Refresh knowledge"
          onPress={() => void refresh()}
          disabled={read(busy)}
        />
      </Row>
      {selected?.bot ? (
        <Text muted size="xs">
          {selected.bot.name}
        </Text>
      ) : null}
      {read(error) ? (
        <Callout tone="danger" title="Knowledge unavailable" icon="warning">
          <Text>{read(error)}</Text>
        </Callout>
      ) : null}
      {selected?.bot ? (
        <Tabs
          label="Knowledge sections"
          value={read(section)}
          onChange={(value) => set(section, value)}
        >
          <Tab value="browse" label="Browse" icon="folder">
            <Browse />
          </Tab>
          <Tab value="configure" label="Configure" icon="settings">
            <Configure />
          </Tab>
        </Tabs>
      ) : !read(error) ? (
        <EmptyState
          icon="bot"
          title="Open a bot"
          description="Knowledge belongs to the bot you are viewing. Select a bot to connect or browse its folder."
        />
      ) : null}
    </Stack>
  )
}
