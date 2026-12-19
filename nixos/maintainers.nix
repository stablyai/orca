# One definition, three importers: the flake's lib.maintainers, the module's
# meta, and the VM test's meta. Spelled out rather than taken from
# lib.maintainers, which nixpkgs does not carry yet — swap for
# `lib.maintainers.gerrydoro` once it lands, here and nowhere else.
{
  gerrydoro = {
    email = "gerrydoro97@gmail.com";
    github = "gerrydoro";
    githubId = 10131418;
    name = "Gerardo Doro";
  };
}
