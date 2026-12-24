# the other application: a small window that stays on top in the bottom right corner
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$f=New-Object System.Windows.Forms.Form; $f.Text='Other app'; $f.TopMost=$true; $f.StartPosition='Manual'; $f.Size=New-Object System.Drawing.Size 220,110
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $f.Location=New-Object System.Drawing.Point ($b.Width-230),($b.Height-170)
$t=New-Object System.Windows.Forms.TextBox; $t.Dock='Fill'; $t.Multiline=$true; $f.Controls.Add($t); [System.Windows.Forms.Application]::Run($f)
