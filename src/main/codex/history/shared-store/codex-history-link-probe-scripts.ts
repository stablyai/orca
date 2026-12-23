// The lock holder retracts uncommitted links on EOF, even if the parent died before its first check.
export const PERL_HISTORY_LINKS = String.raw`
$SIG{PIPE} = 'IGNORE';
my %pending;
my $account = $ENV{ORCA_HISTORY_ACCOUNT};
my $store = $ENV{ORCA_HISTORY_STORE};
while (my $line = <STDIN>) {
  chomp $line;
  if ($line eq 'first') { close($coordination[0]); print "released\n"; next }
  last unless $account && $store && $line =~ /^(publish|commit) (sessions|archived_sessions)$/;
  my ($op, $name) = ($1, $2);
  my $path = "$account/$name";
  if ($op eq 'publish') {
    my $target = "$store/$name";
    if (symlink($target, $path)) {
      my @id = lstat($path);
      $pending{$path} = [$target, @id ? "$id[0]:$id[1]" : undef];
      print "published\n";
      next;
    }
  } elsif (delete $pending{$path}) {
    print "committed\n";
    next;
  }
  print "refused\n";
}
for my $path (keys %pending) {
  my @id = lstat($path);
  my ($target, $identity) = @{$pending{$path}};
  unlink($path) if @id && -l _ && (!defined $identity || "$id[0]:$id[1]" eq $identity) && readlink($path) eq $target;
}
`

export const SH_HISTORY_LINKS = String.raw`
trap '' PIPE
store=$ORCA_HISTORY_STORE
pending_sessions=
pending_archives=
while IFS= read -r line; do
  if [ "$line" = first ]; then exec 3>&-; echo released; continue; fi
  [ -n "$ORCA_HISTORY_ACCOUNT" ] && [ -n "$store" ] || break
  case "$line" in
    'publish sessions'|'publish archived_sessions')
      case "$line" in 'publish sessions') name=sessions ;; *) name=archived_sessions ;; esac
      if ln -sT "$store/$name" "$ORCA_HISTORY_ACCOUNT/$name"; then
        id=$(stat -c '%d:%i' "$ORCA_HISTORY_ACCOUNT/$name") || id=unknown
        if [ "$name" = sessions ]; then pending_sessions=$id; else pending_archives=$id; fi
        echo published
      else echo refused; fi ;;
    'commit sessions') pending_sessions=; echo committed ;;
    'commit archived_sessions') pending_archives=; echo committed ;;
    *) break ;;
  esac
done
retract() {
  [ -n "$2" ] && [ -L "$1" ] && [ "$(readlink "$1")" = "$store/$3" ] || return
  if [ "$2" = unknown ] || [ "$(stat -c '%d:%i' "$1")" = "$2" ]; then rm -f "$1"; fi
}
retract "$ORCA_HISTORY_ACCOUNT/sessions" "$pending_sessions" sessions
retract "$ORCA_HISTORY_ACCOUNT/archived_sessions" "$pending_archives" archived_sessions
exit 0
`

export const POWERSHELL_HISTORY_LINKS = String.raw`
$pending = @{}
$stage = $env:ORCA_HISTORY_STAGE
try {
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ($line -eq 'first') { $coordination[0].Dispose(); [Console]::WriteLine('released'); continue }
    if (!$stage -or !$env:ORCA_HISTORY_ACCOUNT -or $line -notmatch '^(publish|commit) (sessions|archived_sessions)$') { break }
    $path = [IO.Path]::Combine($env:ORCA_HISTORY_ACCOUNT, $Matches[2])
    if ($Matches[1] -eq 'commit') {
      $pending.Remove($path)
      [Console]::WriteLine('committed')
      continue
    }
    try {
      $item = Get-Item -Force -LiteralPath $stage
      if ($item.LinkType -ne 'Junction') { throw 'Invalid staged junction' }
      $identity = @($item.CreationTimeUtc.Ticks, [string]$item.Target)
      [IO.Directory]::Move($stage, $path)
      $pending[$path] = $identity
    } catch { [Console]::WriteLine('refused'); continue }
    [Console]::WriteLine('published')
  }
} finally {
  foreach ($path in $pending.Keys) {
    try {
      $item = Get-Item -Force -LiteralPath $path
      $identity = $pending[$path]
      if ($item.LinkType -eq 'Junction' -and $item.CreationTimeUtc.Ticks -eq $identity[0] -and [string]$item.Target -ceq $identity[1]) {
        [IO.Directory]::Delete($path)
      }
    } catch {}
  }
}
`
