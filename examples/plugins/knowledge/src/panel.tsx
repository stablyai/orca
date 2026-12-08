import { knowledgeFileTree } from './file-tree'
import {
  Button,
  Callout,
  EmptyState,
  Heading,
  IconButton,
  Input,
  on,
  read,
  Row,
  set,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Tree,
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
  nextOffset,
  notice,
  incomplete,
  query,
  selectedFile,
  expandedFolders,
  selectFile,
  toggleFolder,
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
      {read(notice) ? (
        <Text muted size="xs">
          {read(notice)}
        </Text>
      ) : null}
      {read(incomplete) ? (
        <Callout tone="warning" title="Some records need attention" icon="warning">
          <Text>
            Some files are invalid or withheld. Review the folder’s validation issues before relying
            on a search miss.
          </Text>
        </Callout>
      ) : null}
      <Text muted size="xs">
        {read(files).length} of {read(total)} records · opens read-only in the main pane
      </Text>
      {read(files).length ? (
        <Tree
          label="Knowledge files"
          appearance="files"
          items={knowledgeFileTree(read(files))}
          selected={read(selectedFile)}
          expanded={read(expandedFolders)}
          onToggle={({ key, expanded }) => toggleFolder(key, expanded)}
          onSelect={({ key }) => selectFile(key)}
          onAction={({ key }) => selectFile(key, false)}
        />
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
        <Callout
          tone="danger"
          title={read(files).length ? 'Couldn’t complete that action' : 'Knowledge unavailable'}
          icon="warning"
        >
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
